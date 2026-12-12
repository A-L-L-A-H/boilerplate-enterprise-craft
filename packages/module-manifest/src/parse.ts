import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";

import { normalizeManifest, validateManifest, type ValidationResult } from "./validate.js";
import type { ModuleManifest } from "./types.js";

/** Thrown when a manifest cannot be parsed or fails validation. */
export class ManifestError extends Error {
  constructor(
    message: string,
    readonly issues: ValidationResult["issues"] = [],
  ) {
    super(message);
    this.name = "ManifestError";
  }
}

/**
 * Parse and validate a manifest from YAML text.
 *
 * @param source - The YAML document.
 * @returns The normalised manifest.
 * @throws ManifestError when the document is invalid.
 */
export function parseManifest(source: string): ModuleManifest {
  let parsed: unknown;
  try {
    parsed = parseYaml(source);
  } catch (error) {
    throw new ManifestError(
      `manifest is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const result = validateManifest(parsed);
  if (!result.valid) {
    throw new ManifestError(formatIssues(result), result.issues);
  }

  return normalizeManifest(parsed);
}

/**
 * Read and validate a manifest from disk.
 *
 * @param path - Path to the manifest file.
 * @returns The normalised manifest.
 * @throws ManifestError when the file cannot be read or is invalid.
 */
export async function loadManifest(path: string): Promise<ModuleManifest> {
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    throw new ManifestError(
      `cannot read manifest at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return parseManifest(source);
}

/**
 * Format validation issues into a human-readable report.
 *
 * @param result - The validation result.
 * @returns The formatted report.
 */
export function formatIssues(result: ValidationResult): string {
  const lines = result.issues.map((issue) => `  - ${issue.path || "(root)"}: ${issue.message} [${issue.rule}]`);
  return `manifest validation failed:\n${lines.join("\n")}`;
}
