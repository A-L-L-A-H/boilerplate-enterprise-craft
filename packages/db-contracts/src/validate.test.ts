import { describe, expect, it } from "vitest";

import { parseSchema } from "./parse.js";
import { validateSchema } from "./validate.js";

const validSchema = {
  name: "craft",
  tables: [
    {
      name: "users",
      columns: [
        { name: "id", type: "uuid", notNull: true },
        { name: "email", type: "varchar", length: 320, notNull: true, unique: true },
      ],
    },
  ],
};

describe("validateSchema", () => {
  it("accepts a minimal schema", () => {
    const result = validateSchema(validSchema);
    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
  });

  it("rejects a table name that is not snake case", () => {
    const result = validateSchema({
      ...validSchema,
      tables: [{ ...validSchema.tables[0], name: "UserAccounts" }],
    });
    expect(result.issues.some((issue) => issue.rule === "tables.name.format")).toBe(true);
  });

  it("rejects a duplicate table", () => {
    const result = validateSchema({
      ...validSchema,
      tables: [validSchema.tables[0], validSchema.tables[0]],
    });
    expect(result.issues.some((issue) => issue.rule === "tables.name.uniqueItems")).toBe(true);
  });

  it("rejects a duplicate column", () => {
    const result = validateSchema({
      ...validSchema,
      tables: [
        {
          ...validSchema.tables[0],
          columns: [
            { name: "id", type: "uuid" },
            { name: "id", type: "uuid" },
          ],
        },
      ],
    });
    expect(result.issues.some((issue) => issue.rule === "columns.name.uniqueItems")).toBe(true);
  });

  it("rejects an unknown column type", () => {
    const result = validateSchema({
      ...validSchema,
      tables: [
        {
          ...validSchema.tables[0],
          columns: [{ name: "id", type: "quantum" }],
        },
      ],
    });
    expect(result.issues.some((issue) => issue.rule === "schema.type")).toBe(true);
  });

  it("rejects a column that is both nullable and notNull", () => {
    const result = validateSchema({
      ...validSchema,
      tables: [
        {
          ...validSchema.tables[0],
          columns: [{ name: "id", type: "uuid", nullable: true, notNull: true }],
        },
      ],
    });
    expect(result.issues.some((issue) => issue.rule === "columns.nullable.conflict")).toBe(true);
  });

  it("rejects an index that references an unknown column", () => {
    const result = validateSchema({
      ...validSchema,
      tables: [
        {
          ...validSchema.tables[0],
          indexes: [{ name: "users_ghost_idx", columns: ["ghost"] }],
        },
      ],
    });
    expect(result.issues.some((issue) => issue.rule === "indexes.columns.unknown")).toBe(true);
  });

  it("rejects a foreign key that references an unknown table", () => {
    const result = validateSchema({
      ...validSchema,
      tables: [
        {
          ...validSchema.tables[0],
          foreignKeys: [
            {
              name: "users_org_fk",
              columns: ["id"],
              references: "organizations",
              referencedColumns: ["id"],
            },
          ],
        },
      ],
    });
    expect(
      result.issues.some((issue) => issue.rule === "foreignKeys.references.unknown"),
    ).toBe(true);
  });

  it("rejects a foreign key that references an unknown column", () => {
    const result = validateSchema({
      ...validSchema,
      tables: [
        {
          ...validSchema.tables[0],
          foreignKeys: [
            {
              name: "users_self_fk",
              columns: ["ghost"],
              references: "users",
              referencedColumns: ["id"],
            },
          ],
        },
      ],
    });
    expect(result.issues.some((issue) => issue.rule === "foreignKeys.columns.unknown")).toBe(true);
  });
});

describe("parseSchema", () => {
  it("parses a YAML schema", () => {
    const schema = parseSchema(`
name: craft
tables:
  - name: users
    columns:
      - name: id
        type: uuid
        notNull: true
`);

    expect(schema.name).toBe("craft");
    expect(schema.tables).toHaveLength(1);
  });

  it("throws for an invalid schema", () => {
    expect(() => parseSchema("name: craft\ntables:\n  - name: BadName\n")).toThrow(
      /schema validation failed/,
    );
  });

  it("throws for malformed YAML", () => {
    expect(() => parseSchema("name: [unclosed")).toThrow(/not valid YAML/);
  });
});
