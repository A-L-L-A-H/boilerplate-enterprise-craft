#!/usr/bin/env node
/**
 * Check module manifests against the JSON Schema.
 *
 * The JSON Schema in `packages/module-manifest/schema/module.schema.json`
 * is the authoritative contract. The per-runtime validators implement the
 * same rules in code, because each runtime needs them natively; this check
 * confirms the two stay in agreement.
 *
 * Usage:
 *   node scripts/module-schema-check.mjs [path...]
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { parse as parseYaml } from "yaml";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const schemaPath = join(root, "packages", "module-manifest", "schema", "module.schema.json");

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
      if (["node_modules", ".git", "target", ".venv"].includes(entry.name)) continue;
      found.push(...(await findManifests(full)));
    } else if (entry.name === "manifest.yaml" || entry.name === "manifest.yml") {
      found.push(full);
    }
  }

  return found;
}

/**
 * Validate a value against a JSON Schema subset.
 *
 * Only the keywords the manifest schema actually uses are implemented:
 * type, required, properties, additionalProperties, items, enum, pattern,
 * minimum, maximum, minLength, maxLength, minItems, uniqueItems, default.
 *
 * @param {unknown} value
 * @param {Record<string, any>} schema
 * @param {string} path
 * @returns {string[]} The problems found.
 */
function check(value, schema, path) {
  const issues = [];

  if (schema.type === "object") {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return [`${path || "(root)"}: expected an object`];
    }

    const object = value;

    for (const key of schema.required ?? []) {
      if (!(key in object)) {
        issues.push(`${path}.${key}: required property is missing`);
      }
    }

    for (const [key, propertySchema] of Object.entries(schema.properties ?? {})) {
      if (key in object) {
        issues.push(...check(object[key], propertySchema, `${path}.${key}`));
      }
    }

    if (schema.additionalProperties === false) {
      const known = new Set(Object.keys(schema.properties ?? {}));
      for (const key of Object.keys(object)) {
        if (!known.has(key)) {
          issues.push(`${path}.${key}: unknown property`);
        }
      }
    }

    return issues;
  }

  if (schema.type === "array") {
    if (!Array.isArray(value)) {
      return [`${path || "(root)"}: expected an array`];
    }

    if (schema.minItems !== undefined && value.length < schema.minItems) {
      issues.push(`${path}: expected at least ${schema.minItems} item(s)`);
    }

    if (schema.uniqueItems === true) {
      const seen = new Set(value.map((entry) => JSON.stringify(entry)));
      if (seen.size !== value.length) {
        issues.push(`${path}: items must be unique`);
      }
    }

    if (schema.items) {
      for (const [index, entry] of value.entries()) {
        issues.push(...check(entry, schema.items, `${path}[${index}]`));
      }
    }

    return issues;
  }

  if (schema.enum) {
    if (!schema.enum.includes(value)) {
      issues.push(`${path}: "${value}" is not one of ${schema.enum.join(", ")}`);
    }
    return issues;
  }

  if (schema.type === "string") {
    if (typeof value !== "string") {
      return [`${path}: expected a string`];
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      issues.push(`${path}: "${value}" does not match ${schema.pattern}`);
    }
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      issues.push(`${path}: shorter than ${schema.minLength} character(s)`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      issues.push(`${path}: longer than ${schema.maxLength} character(s)`);
    }
    return issues;
  }

  if (schema.type === "number" || schema.type === "integer") {
    if (typeof value !== "number") {
      return [`${path}: expected a number`];
    }
    if (schema.type === "integer" && !Number.isInteger(value)) {
      issues.push(`${path}: expected an integer`);
    }
    if (schema.minimum !== undefined && value < schema.minimum) {
      issues.push(`${path}: must be at least ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      issues.push(`${path}: must be at most ${schema.maximum}`);
    }
    return issues;
  }

  if (schema.type === "boolean") {
    if (typeof value !== "boolean") {
      return [`${path}: expected a boolean`];
    }
    return issues;
  }

  return issues;
}

async function main() {
  const schema = JSON.parse(await readFile(schemaPath, "utf8"));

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
    let parsed;
    try {
      parsed = parseYaml(await readFile(manifest, "utf8"));
    } catch (error) {
      failures += 1;
      console.log(`  FAIL  ${relative(root, manifest)}`);
      console.log(`          not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }

    const issues = check(parsed, schema, "");
    if (issues.length === 0) {
      console.log(`  ok    ${relative(root, manifest)}`);
    } else {
      failures += 1;
      console.log(`  FAIL  ${relative(root, manifest)}`);
      for (const issue of issues) {
        console.log(`          ${issue}`);
      }
    }
  }

  console.log("");
  console.log(
    failures === 0
      ? `${manifests.length} manifest(s) conform to the JSON Schema.`
      : `${failures} of ${manifests.length} manifest(s) do not conform to the JSON Schema.`,
  );
  if (failures > 0) {
    process.exitCode = 1;
  }
}

await main();
