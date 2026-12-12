#!/usr/bin/env node
/**
 * Guard against hand-written SQL in the application code.
 *
 * Every query must go through the query builder, so the values are always
 * parameterised. This check fails the build when a query string is
 * assembled by hand, which is where SQL injection would creep in.
 *
 * The generated adapters and the Ent client are excluded: they are
 * produced from the declarative schema, and the Ent client is the ORM
 * itself.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

// The patterns require a SQL-looking context, so the query builders
// (`db.select().from(users)`) are not mistaken for hand-written SQL.
const PATTERNS = [
  { pattern: /["'`][^"'`]*\bSELECT\b[^"'`]*\bFROM\b/i, rule: "raw.select" },
  { pattern: /["'`][^"'`]*\bINSERT\s+INTO\b/i, rule: "raw.insert" },
  { pattern: /["'`][^"'`]*\bUPDATE\b[^"'`]*\bSET\b/i, rule: "raw.update" },
  { pattern: /["'`][^"'`]*\bDELETE\s+FROM\b/i, rule: "raw.delete" },
  { pattern: /["'`][^"'`]*\bDROP\s+TABLE\b/i, rule: "raw.drop" },
  { pattern: /["'`][^"'`]*\bTRUNCATE\b/i, rule: "raw.truncate" },
];

// The files allowed to read the database catalogue. The reconciliation
// has to know whether the schema exists, and that is the only query that
// is not expressed through the query builder.
const ALLOWED_FILES = new Set([
  "apps/lib-rs/src/db/mod.rs",
]);

const EXCLUDED_DIRECTORIES = new Set([
  "node_modules",
  ".venv",
  "target",
  "dist",
  "build",
  ".turbo",
  ".git",
  "coverage",
  "__pycache__",
]);

const SOURCE_EXTENSIONS = new Set([".ts", ".go", ".py", ".rs"]);

/**
 * Collect every source file to check.
 *
 * @param {string} directory
 * @returns {Promise<string[]>}
 */
async function collectSources(directory) {
  const files = [];

  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return files;
  }

  for (const entry of entries) {
    const full = join(directory, entry.name);
    const name = entry.name;

    if (entry.isDirectory()) {
      if (EXCLUDED_DIRECTORIES.has(name)) continue;
      // The generated adapters and the ORM client are excluded: they come
      // from the declarative schema.
      if (name === "ent" || name === "gen") continue;
      files.push(...(await collectSources(full)));
    } else {
      const extension = name.slice(name.lastIndexOf("."));
      if (!SOURCE_EXTENSIONS.has(extension)) continue;

      // The generated adapters come from the declarative schema.
      if (name.endsWith(".generated.ts") || name.endsWith("_generated.py")) continue;
      if (name.endsWith(".generated.rs")) continue;

      // The tests verify the schema itself, so they legitimately read the
      // catalogue. The guard protects the application code.
      if (name.endsWith("_test.go") || name.endsWith(".test.ts")) continue;
      if (name.startsWith("test_") || name.endsWith("_test.py")) continue;
      if (name.endsWith(".test.rs")) continue;
      // The Rust integration tests live in a `tests` directory.
      if (full.includes(`${join("tests", "")}`)) continue;

      files.push(full);
    }
  }

  return files;
}

/**
 * Report the lines in a file that look like hand-written SQL.
 *
 * @param {string} source
 * @returns {Array<{ line: number, rule: string, text: string }>}
 */
function findRawSql(source) {
  const findings = [];
  const lines = source.split("\n");

  lines.forEach((text, index) => {
    for (const { pattern, rule } of PATTERNS) {
      if (pattern.test(text)) {
        findings.push({ line: index + 1, rule, text: text.trim() });
      }
    }
  });

  return findings;
}

async function main() {
  const roots = [join(root, "apps"), join(root, "packages")];

  const sources = [];
  for (const directory of roots) {
    sources.push(...(await collectSources(directory)));
  }

  let failures = 0;

  for (const source of sources) {
    const display = relative(root, source);
    if (ALLOWED_FILES.has(display)) continue;

    const content = await readFile(source, "utf8");
    const findings = findRawSql(content);

    if (findings.length > 0) {
      failures += 1;
      console.log(`  FAIL  ${display}`);
      for (const finding of findings) {
        console.log(`          line ${finding.line}: ${finding.text} [${finding.rule}]`);
      }
    }
  }

  console.log("");
  if (failures === 0) {
    console.log(`${sources.length} source file(s) checked: no hand-written SQL found.`);
    return;
  }
  console.log(`${failures} file(s) contain hand-written SQL.`);
  process.exitCode = 1;
}

await main();
