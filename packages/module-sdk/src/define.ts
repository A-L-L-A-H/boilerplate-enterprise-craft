import {
  normalizeManifest,
  validateManifest,
  type ModuleManifest,
} from "@craft/module-manifest";

import type { ModuleDefinition } from "./types.js";

/**
 * Define a module.
 *
 * The manifest is validated at definition time, so an invalid module
 * fails the moment it is loaded rather than at request time.
 *
 * @param definition - The module definition.
 * @returns The definition, unchanged.
 * @throws When the manifest is invalid.
 */
export function defineModule(definition: ModuleDefinition): ModuleDefinition {
  const result = validateManifest(definition.manifest);
  if (!result.valid) {
    const issues = result.issues
      .map((issue) => `  - ${issue.path || "(root)"}: ${issue.message} [${issue.rule}]`)
      .join("\n");
    throw new Error(
      `module "${String(definition.manifest?.id)}" has an invalid manifest:\n${issues}`,
    );
  }
  return definition;
}

/**
 * Build a manifest with the platform defaults applied.
 *
 * Useful when a module is assembled in code rather than read from YAML.
 *
 * @param input - The raw manifest fields.
 * @returns The normalised manifest.
 */
export function createManifest(input: Partial<ModuleManifest> & { id: string }): ModuleManifest {
  return normalizeManifest({
    version: "0.0.0",
    platform: ">=0.1.0",
    provides: [],
    ...input,
  });
}
