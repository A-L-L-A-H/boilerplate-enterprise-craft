import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";

import { validateSchema, type SchemaIssue } from "./validate.js";
import type { DatabaseSchema } from "./types.js";

/** Thrown when a schema cannot be parsed or fails validation. */
export class SchemaError extends Error {
  constructor(
    message: string,
    readonly issues: SchemaIssue[] = [],
  ) {
    super(message);
    this.name = "SchemaError";
  }
}

/**
 * Parse and validate a schema from YAML text.
 *
 * @param source - The YAML document.
 * @returns The parsed schema.
 * @throws SchemaError when the document is invalid.
 */
export function parseSchema(source: string): DatabaseSchema {
  let parsed: unknown;
  try {
    parsed = parseYaml(source);
  } catch (error) {
    throw new SchemaError(
      `schema is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const result = validateSchema(parsed);
  if (!result.valid) {
    throw new SchemaError(formatSchemaIssues(result), result.issues);
  }

  return parsed as DatabaseSchema;
}

/**
 * Read and validate a schema from disk.
 *
 * @param path - Path to the schema file.
 * @returns The parsed schema.
 * @throws SchemaError when the file cannot be read or is invalid.
 */
export async function loadSchema(path: string): Promise<DatabaseSchema> {
  let source: string;
  try {
    source = await readFile(path, "utf8");
  } catch (error) {
    throw new SchemaError(
      `cannot read schema at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return parseSchema(source);
}

/**
 * Format validation issues into a human-readable report.
 *
 * @param result - The validation result.
 * @returns The formatted report.
 */
export function formatSchemaIssues(result: { issues: SchemaIssue[] }): string {
  const lines = result.issues.map(
    (issue) => `  - ${issue.path || "(root)"}: ${issue.message} [${issue.rule}]`,
  );
  return `schema validation failed:\n${lines.join("\n")}`;
}
