import { z } from "zod";

import { COLUMN_TYPES, type ColumnType, type DatabaseSchema } from "./types.js";

/** A single problem found in a schema. */
export interface SchemaIssue {
  /** Dotted path to the offending field. */
  path: string;
  /** What went wrong. */
  message: string;
  /** Machine-readable rule identifier. */
  rule: string;
}

/** The outcome of validating a schema. */
export interface SchemaValidationResult {
  /** Whether the schema is valid. */
  valid: boolean;
  /** Every problem found. */
  issues: SchemaIssue[];
}

const TABLE_PATTERN = /^[a-z][a-z0-9_]*$/;
const COLUMN_PATTERN = /^[a-z][a-z0-9_]*$/;
const INDEX_PATTERN = /^[a-z][a-z0-9_]*$/;

const ColumnTypeSchema = z.enum(COLUMN_TYPES);

const ColumnDefinitionSchema = z.object({
  name: z.string(),
  type: ColumnTypeSchema,
  nullable: z.boolean().optional(),
  default: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
  length: z.number().int().positive().optional(),
  unique: z.boolean().optional(),
  notNull: z.boolean().optional(),
  primaryKey: z.boolean().optional(),
  description: z.string().optional(),
});

const IndexDefinitionSchema = z.object({
  name: z.string(),
  columns: z.array(z.string()).min(1),
  unique: z.boolean().optional(),
  method: z.string().optional(),
});

const ForeignKeyDefinitionSchema = z.object({
  name: z.string(),
  columns: z.array(z.string()).min(1),
  references: z.string(),
  referencedColumns: z.array(z.string()).min(1),
  onDelete: z.enum(["cascade", "restrict", "set null", "no action"]).optional(),
});

const TableDefinitionSchema = z.object({
  name: z.string(),
  module: z.string().optional(),
  description: z.string().optional(),
  columns: z.array(ColumnDefinitionSchema).min(1),
  indexes: z.array(IndexDefinitionSchema).optional(),
  foreignKeys: z.array(ForeignKeyDefinitionSchema).optional(),
});

const DatabaseSchemaSchema = z.object({
  name: z.string(),
  tables: z.array(TableDefinitionSchema),
});

/**
 * Validate a schema and return every problem found.
 *
 * The rules here are duplicated in the Go, Python and Rust runtimes so a
 * schema behaves identically everywhere.
 *
 * @param input - The parsed schema.
 * @returns The validation result.
 */
export function validateSchema(input: unknown): SchemaValidationResult {
  const issues: SchemaIssue[] = [];

  const parsed = DatabaseSchemaSchema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      issues.push({
        path: issue.path.join("."),
        message: issue.message,
        rule: "schema.type",
      });
    }
    return { valid: false, issues };
  }

  const schema = parsed.data as DatabaseSchema;

  if (!schema.name) {
    issues.push({ path: "name", message: "schema name is required", rule: "schema.name" });
  }

  const seenTables = new Set<string>();
  for (const [index, table] of schema.tables.entries()) {
    const path = `tables[${index}]`;

    if (!TABLE_PATTERN.test(table.name)) {
      issues.push({
        path: `${path}.name`,
        message: `table name "${table.name}" must be lower snake case`,
        rule: "tables.name.format",
      });
    } else if (seenTables.has(table.name)) {
      issues.push({
        path: `${path}.name`,
        message: `duplicate table "${table.name}"`,
        rule: "tables.name.uniqueItems",
      });
    } else {
      seenTables.add(table.name);
    }

    validateColumns(table, path, issues);
    validateIndexes(table, path, issues);
    validateForeignKeys(table, path, issues);
  }

  // A foreign key may only reference a table in the same schema, or one
  // owned by a module outside it. Referencing an unknown table would
  // produce a schema that cannot be reconciled.
  for (const [index, table] of schema.tables.entries()) {
    for (const [fkIndex, foreignKey] of (table.foreignKeys ?? []).entries()) {
      if (!seenTables.has(foreignKey.references)) {
        issues.push({
          path: `tables[${index}].foreignKeys[${fkIndex}].references`,
          message: `foreign key references unknown table "${foreignKey.references}"`,
          rule: "foreignKeys.references.unknown",
        });
      }
    }
  }

  return { valid: issues.length === 0, issues };
}

function validateColumns(
  table: DatabaseSchema["tables"][number],
  path: string,
  issues: SchemaIssue[],
): void {
  const seen = new Set<string>();

  for (const [index, column] of table.columns.entries()) {
    const columnPath = `${path}.columns[${index}]`;

    if (!COLUMN_PATTERN.test(column.name)) {
      issues.push({
        path: `${columnPath}.name`,
        message: `column name "${column.name}" must be lower snake case`,
        rule: "columns.name.format",
      });
    } else if (seen.has(column.name)) {
      issues.push({
        path: `${columnPath}.name`,
        message: `duplicate column "${column.name}" in table "${table.name}"`,
        rule: "columns.name.uniqueItems",
      });
    } else {
      seen.add(column.name);
    }

    if (!COLUMN_TYPES.includes(column.type as ColumnType)) {
      issues.push({
        path: `${columnPath}.type`,
        message: `unknown column type "${column.type}"`,
        rule: "columns.type.enum",
      });
    }

    if (
      (column.type === "varchar" || column.type === "text") &&
      column.length !== undefined &&
      column.length < 1
    ) {
      issues.push({
        path: `${columnPath}.length`,
        message: "length must be a positive integer",
        rule: "columns.length",
      });
    }

    // A column cannot be both nullable and explicitly not null.
    if (column.nullable === true && column.notNull === true) {
      issues.push({
        path: `${columnPath}.nullable`,
        message: "a column cannot be both nullable and notNull",
        rule: "columns.nullable.conflict",
      });
    }
  }
}

function validateIndexes(
  table: DatabaseSchema["tables"][number],
  path: string,
  issues: SchemaIssue[],
): void {
  const columnNames = new Set(table.columns.map((column) => column.name));
  const seen = new Set<string>();

  for (const [index, index_] of (table.indexes ?? []).entries()) {
    const indexPath = `${path}.indexes[${index}]`;

    if (!INDEX_PATTERN.test(index_.name)) {
      issues.push({
        path: `${indexPath}.name`,
        message: `index name "${index_.name}" must be lower snake case`,
        rule: "indexes.name.format",
      });
    } else if (seen.has(index_.name)) {
      issues.push({
        path: `${indexPath}.name`,
        message: `duplicate index "${index_.name}"`,
        rule: "indexes.name.uniqueItems",
      });
    } else {
      seen.add(index_.name);
    }

    for (const [columnIndex, column] of index_.columns.entries()) {
      if (!columnNames.has(column)) {
        issues.push({
          path: `${indexPath}.columns[${columnIndex}]`,
          message: `index references unknown column "${column}"`,
          rule: "indexes.columns.unknown",
        });
      }
    }
  }
}

function validateForeignKeys(
  table: DatabaseSchema["tables"][number],
  path: string,
  issues: SchemaIssue[],
): void {
  const columnNames = new Set(table.columns.map((column) => column.name));

  for (const [index, foreignKey] of (table.foreignKeys ?? []).entries()) {
    const fkPath = `${path}.foreignKeys[${index}]`;

    for (const [columnIndex, column] of foreignKey.columns.entries()) {
      if (!columnNames.has(column)) {
        issues.push({
          path: `${fkPath}.columns[${columnIndex}]`,
          message: `foreign key references unknown column "${column}"`,
          rule: "foreignKeys.columns.unknown",
        });
      }
    }

    if (foreignKey.columns.length !== foreignKey.referencedColumns.length) {
      issues.push({
        path: `${fkPath}.referencedColumns`,
        message: "foreign key column counts must match",
        rule: "foreignKeys.length.mismatch",
      });
    }
  }
}
