/**
 * The declarative schema contract.
 *
 * A table is declared once, here, in a language-neutral form. Each runtime
 * translates the declaration into its own ORM's schema objects, so adding
 * a column means editing one file and all four services stay in step.
 *
 * The declaration drives reconciliation against the live database. There
 * are no migration files, and no runtime assembles a SQL string from user
 * input: the query builders parameterise every value.
 */

/** The column types the platform understands. */
export const COLUMN_TYPES = [
  "uuid",
  "text",
  "varchar",
  "integer",
  "bigint",
  "boolean",
  "timestamp",
  "timestamptz",
  "date",
  "json",
  "jsonb",
  "numeric",
  "uuid_array",
  "text_array",
] as const;

export type ColumnType = (typeof COLUMN_TYPES)[number];

/**
 * A column in a table.
 *
 * `null` is explicit: a nullable column and a column with a default of
 * null are different things, and the distinction survives translation.
 */
export interface ColumnDefinition {
  /** Column name, lower snake case. */
  name: string;
  /** The column's type. */
  type: ColumnType;
  /** Whether the column accepts null. */
  nullable?: boolean;
  /** The column's default. */
  default?: string | number | boolean | null;
  /** Maximum length, for text and varchar columns. */
  length?: number;
  /** Whether the column is unique. */
  unique?: boolean;
  /** Whether the column must be present. */
  notNull?: boolean;
  /** Whether the column is the table's primary key. */
  primaryKey?: boolean;
  /** A human-readable description. */
  description?: string;
}

/** An index on a table. */
export interface IndexDefinition {
  /** Index name. */
  name: string;
  /** The indexed columns, in order. */
  columns: string[];
  /** Whether the index enforces uniqueness. */
  unique?: boolean;
  /** Index method, e.g. `btree` or `gin`. */
  method?: string;
}

/** A foreign key to another table. */
export interface ForeignKeyDefinition {
  /** Constraint name. */
  name: string;
  /** The referencing columns. */
  columns: string[];
  /** The referenced table. */
  references: string;
  /** The referenced columns. */
  referencedColumns: string[];
  /** What happens to the referencing row when the referenced row is deleted. */
  onDelete?: "cascade" | "restrict" | "set null" | "no action";
}

/** A table declaration. */
export interface TableDefinition {
  /** Table name, lower snake case. */
  name: string;
  /** The module that owns the table. */
  module?: string;
  /** A human-readable description. */
  description?: string;
  /** The table's columns. */
  columns: ColumnDefinition[];
  /** The table's indexes. */
  indexes?: IndexDefinition[];
  /** The table's foreign keys. */
  foreignKeys?: ForeignKeyDefinition[];
}

/**
 * A complete schema.
 *
 * The schema is the set of tables the platform owns. Reconciliation
 * creates what is missing and never drops what is present.
 */
export interface DatabaseSchema {
  /** The schema name. */
  name: string;
  /** The declared tables. */
  tables: TableDefinition[];
}
