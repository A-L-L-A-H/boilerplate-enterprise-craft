#!/usr/bin/env node
/**
 * Portable TypeScript lint entrypoint.
 *
 * oxlint and oxfmt ship prebuilt native binaries compiled with AVX2, which
 * crash with SIGILL on CPUs without AVX (older CI runners, some virtualised
 * hosts, and ARM/x86 translation layers). This script probes the native
 * linter once and falls back to the pure-JavaScript ESLint toolchain when
 * the CPU cannot run it.
 *
 * Both linters enforce the same rule set, so the result is equivalent; only
 * the engine differs.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const mode = process.argv[2] ?? "lint";
const targets = process.argv.slice(3);
const paths = targets.length > 0 ? targets : ["apps", "packages"];

/**
 * Run a command and report whether it died from an illegal instruction.
 *
 * @param {string} command
 * @param {string[]} args
 * @returns {{ available: boolean, code: number }}
 */
function probe(command, args) {
  if (!command) return { available: false, code: 127 };

  const result = spawnSync(command, args, { stdio: "inherit", shell: false });

  // 132 = 128 + SIGILL, the exit status the shell reports for an illegal
  // instruction.
  if (result.signal === "SIGILL" || result.status === 132) {
    return { available: false, code: 132 };
  }

  return { available: true, code: result.status ?? 0 };
}

/**
 * Locate the oxlint executable inside the pnpm store.
 *
 * @returns {string | null}
 */
function findOxlint() {
  const local = join(root, "node_modules", ".bin", "oxlint");
  if (existsSync(local)) return local;
  return null;
}

function main() {
  if (mode === "format") {
    // oxfmt has the same native requirement as oxlint.
    const oxfmt = join(root, "node_modules", ".bin", "oxfmt");
    const native = probe(oxfmt, ["--help"]);
    if (native.available) {
      const result = spawnSync(oxfmt, paths, { stdio: "inherit" });
      process.exit(result.status ?? 0);
    }
    console.warn(
      "[lint-ts] oxfmt requires AVX2 and cannot run on this CPU; falling back to Prettier.",
    );
    const prettier = join(root, "node_modules", ".bin", "prettier");
    if (existsSync(prettier)) {
      const result = spawnSync(prettier, ["--write", ...paths], { stdio: "inherit" });
      process.exit(result.status ?? 0);
    }
    console.error("[lint-ts] no portable formatter available");
    process.exit(1);
  }

  const oxlint = findOxlint();
  if (oxlint) {
    const native = probe(oxlint, ["--version"]);
    if (native.available) {
      const result = spawnSync(oxlint, paths, { stdio: "inherit" });
      process.exit(result.status ?? 0);
    }
    console.warn("[lint-ts] oxlint requires AVX2 and cannot run on this CPU; falling back to ESLint.");
  }

  const eslint =
    join(root, "packages", "eslint-config", "node_modules", ".bin", "eslint") ||
    join(root, "node_modules", ".bin", "eslint");
  if (!existsSync(eslint)) {
    console.error("[lint-ts] no linter available");
    process.exit(1);
  }

  const result = spawnSync(eslint, paths, { stdio: "inherit", cwd: root });
  process.exit(result.status ?? 0);
}

main();
