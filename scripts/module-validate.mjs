#!/usr/bin/env node
/**
 * Validate Craft module manifests.
 *
 * The manifest is validated with the TypeScript runtime by default. The
 * other runtimes expose the same rules, and `make module validate` runs
 * them all, so a manifest that passes here passes everywhere.
 *
 * Usage:
 *   node scripts/module-validate.mjs [path...]
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { parseManifest } from "@craft/module-manifest";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * Find every manifest file under a directory.
 *
 * @param {string} directory
 * @returns {Promise<string[]>}
 */
async function findManifests(directory) {
  const found = [];

  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return found;
  }

  for (const entry of entries) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "target") {
        continue;
      }
      found.push(...(await findManifests(full)));
    } else if (entry.name === "manifest.yaml" || entry.name === "manifest.yml") {
      found.push(full);
    }
  }

  return found;
}

/**
 * Validate a single manifest file.
 *
 * @param {string} path
 * @returns {{ path: string, ok: boolean, issues: unknown[] }}
 */
async function validateFile(path) {
  let source;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    return {
      path,
      ok: false,
      issues: [{ path: "", message: `cannot read file: ${String(error)}`, rule: "file.read" }],
    };
  }

  try {
    parseManifest(source);
    return { path, ok: true, issues: [] };
  } catch (error) {
    const issues =
      error && typeof error === "object" && "issues" in error
        ? error.issues
        : [{ path: "", message: String(error), rule: "manifest.parse" }];
    return { path, ok: false, issues };
  }
}

async function main() {
  const targets = process.argv.slice(2);
  const directories = targets.length > 0 ? targets : [join(root, "modules")];

  const manifests = [];
  for (const target of directories) {
    try {
      const info = await stat(target);
      if (info.isDirectory()) {
        manifests.push(...(await findManifests(target)));
      } else {
        manifests.push(target);
      }
    } catch {
      // A missing directory simply means there are no modules yet.
      console.log(`  --   ${relative(root, target)}: path does not exist, skipping`);
    }
  }

  if (manifests.length === 0) {
    console.log("No module manifests found.");
    return;
  }

  let failures = 0;
  for (const manifest of manifests.sort()) {
    const result = await validateFile(manifest);
    const display = relative(root, manifest);
    if (result.ok) {
      console.log(`  ok    ${display}`);
    } else {
      failures += 1;
      console.log(`  FAIL  ${display}`);
      for (const issue of result.issues) {
        console.log(`  - ${issue.path || "(root)"}: ${issue.message} [${issue.rule ?? "?"}]`);
      }
    }
  }

  console.log("");
  console.log(
    failures === 0
      ? `${manifests.length} manifest(s) valid.`
      : `${failures} of ${manifests.length} manifest(s) invalid.`,
  );
  if (failures > 0) {
    process.exitCode = 1;
  }
}

await main();
