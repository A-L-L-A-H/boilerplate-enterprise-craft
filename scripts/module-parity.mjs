#!/usr/bin/env node
/**
 * Cross-runtime manifest parity check.
 *
 * The manifest contract is implemented four times, once per runtime. A
 * disagreement between runtimes would let a manifest pass in one service
 * and fail in another, which is exactly the failure mode the shared
 * contract is meant to prevent.
 *
 * This script runs every runtime against the same fixture cases and
 * asserts that all four produce the same verdict and the same rule
 * identifiers.
 *
 * Usage:
 *   node scripts/module-parity.mjs
 */
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const fixturesPath = join(root, "tests", "fixtures", "modules", "cases.json");

/**
 * Run a validator against a directory of manifests.
 *
 * @param {{ command: string, args: string[], cwd: string }} runner
 * @param {string} directory
 * @returns {{ valid: boolean, rules: string[] }}
 */
function runValidator(runner, directory) {
  const result = spawnSync(runner.command, [...runner.args, directory], {
    cwd: runner.cwd,
    encoding: "utf8",
    env: { ...process.env, PATH: `/opt/node-v26.15.0/bin:${process.env.PATH ?? ""}` },
  });

  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;

  // Every validator prints a "FAIL <path>" header for an invalid manifest
  // and one line per issue, each starting with "  - " and ending with the
  // rule identifier in brackets. Build chatter from `go run` and
  // `cargo run` is ignored because it does not follow that shape.
  const failed = output.split("\n").some((line) => line.includes("FAIL"));

  const issueLines = output
    .split("\n")
    .filter((line) => /^\s*-\s/.test(line) && /\[[A-Za-z][A-Za-z0-9._]*\]/.test(line));

  // Rule identifiers are dotted paths such as `requires.selfReference`.
  // Build chatter such as `[running]` has no dot and is filtered out.
  const rules = issueLines
    .flatMap((line) => [...line.matchAll(/\[([A-Za-z][A-Za-z0-9._]*)\]/g)].map((match) => match[1]))
    .filter((rule) => rule.includes("."));

  return { valid: result.status === 0 && !failed, rules: [...new Set(rules)].sort() };
}

/**
 * The validators, one per runtime.
 */
const RUNNERS = [
  {
    name: "typescript",
    command: "node",
    args: [join(root, "scripts", "module-validate.mjs")],
    cwd: root,
  },
  {
    name: "go",
    command: "go",
    args: ["run", "./cmd/module-validate"],
    cwd: join(root, "apps", "api-go"),
  },
  {
    name: "python",
    command: "uv",
    args: ["run", "python", "-m", "craft_worker.module.validate_cli"],
    cwd: join(root, "apps", "worker-py"),
  },
  {
    name: "rust",
    command: "cargo",
    args: ["run", "--quiet", "--bin", "module-validate", "--"],
    cwd: join(root, "apps", "lib-rs"),
  },
];

async function main() {
  const { cases } = JSON.parse(await readFile(fixturesPath, "utf8"));

  let failures = 0;
  const workspace = await mkdtemp(join(tmpdir(), "craft-parity-"));

  try {
    for (const testCase of cases) {
      const directory = join(workspace, testCase.name);
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "manifest.yaml"), testCase.manifest, "utf8");

      const verdicts = new Map();

      for (const runner of RUNNERS) {
        const verdict = runValidator(runner, directory);
        verdicts.set(runner.name, verdict);
      }

      const reference = verdicts.get("typescript");
      const expectedRules = [...testCase.rules].sort();
      const referenceMatches = reference.valid === testCase.valid &&
        JSON.stringify(reference.rules) === JSON.stringify(expectedRules);

      const disagreements = [...verdicts.entries()].filter(
        ([name, verdict]) =>
          verdict.valid !== reference.valid ||
          JSON.stringify(verdict.rules) !== JSON.stringify(reference.rules),
      );

      if (!referenceMatches || disagreements.length > 0) {
        failures += 1;
        console.log(`  FAIL  ${testCase.name}`);
        console.log(`          expected valid=${testCase.valid} rules=[${expectedRules.join(", ")}]`);
        console.log(`          typescript valid=${reference.valid} rules=[${reference.rules.join(", ")}]`);
        for (const [name, verdict] of disagreements) {
          console.log(`          ${name} disagrees: valid=${verdict.valid} rules=[${verdict.rules.join(", ")}]`);
        }
      } else {
        console.log(`  ok    ${testCase.name} (all 4 runtimes agree)`);
      }
    }
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }

  console.log("");
  if (failures === 0) {
    console.log(`${cases.length} case(s): all four runtimes agree.`);
    return;
  }
  console.log(`${failures} of ${cases.length} case(s) disagree across runtimes.`);
  process.exitCode = 1;
}

await main();
