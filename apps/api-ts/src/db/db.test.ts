import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { connect, type Database } from "./client.js";
import { reconcile } from "./reconcile.generated.js";
import { UsersRepository } from "./users.repository.js";

/**
 * The database URL for the integration tests.
 *
 * The tests need a real Postgres, because the behaviour under test is
 * the schema reconciliation itself: a unit test with a mocked driver
 * would not prove that the table is actually created.
 */
const DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  "postgres://craft:craft@localhost:5432/craft?sslmode=disable";

/**
 * Build an email that is unique to this test run.
 *
 * The prefix marks the row as a test row, so it can be cleaned up.
 */
function uniqueEmail(prefix: string): string {
  return `test-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
}

let db: Database;
let close: () => Promise<void>;

beforeAll(async () => {
  const connection = connect(DATABASE_URL);
  db = connection.db;
  close = connection.close;

  // The rows the earlier test runs left behind are removed, so a leftover
  // row cannot affect the result.
  await db.execute(`DELETE FROM "craft"."users" WHERE email LIKE 'test-%@example.com'`);
});

afterAll(async () => {
  await close();
});

describe("schema reconciliation", () => {
  it("creates the declared tables on an empty database", async () => {
    await reconcile(db);

    const result = await db.execute<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_name = 'users'`,
    );

    expect(result.length).toBe(1);
  });

  it("is idempotent when run again", async () => {
    await reconcile(db);
    await reconcile(db);

    const result = await db.execute<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_name = 'users'`,
    );

    expect(result.length).toBe(1);
  });

  it("creates the declared columns", async () => {
    const result = await db.execute<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'users'`,
    );

    const columns = result.map((row) => row.column_name);
    expect(columns).toContain("email");
    expect(columns).toContain("display_name");
    expect(columns).toContain("status");
    expect(columns).toContain("created_at");
  });

  it("creates the declared indexes", async () => {
    const result = await db.execute<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'users'`,
    );

    const indexes = result.map((row) => row.indexname);
    expect(indexes).toContain("users_status_idx");
    expect(indexes).toContain("users_created_at_idx");
  });
});

describe("UsersRepository", () => {
  it("persists a user and reads it back", async () => {
    const repository = new UsersRepository(db);

    const email = uniqueEmail("ada");

    const created = await repository.create({
      email,
      displayName: "Ada Lovelace",
      passwordHash: "hash",
    });

    expect(created.id).toBeTruthy();
    expect(created.email).toBe(email);
    expect(created.displayName).toBe("Ada Lovelace");
    expect(created.status).toBe("active");

    const found = await repository.findById(created.id);
    expect(found?.email).toBe(email);
  });

  it("keeps the data across a reconnect", async () => {
    const repository = new UsersRepository(db);

    const created = await repository.create({
      email: uniqueEmail("grace"),
      displayName: "Grace Hopper",
      passwordHash: "hash",
    });

    // A second client stands in for a restarted process.
    const second = connect(DATABASE_URL);
    try {
      const found = await new UsersRepository(second.db).findById(created.id);
      expect(found?.displayName).toBe("Grace Hopper");
    } finally {
      await second.close();
    }
  });

  it("rejects a duplicate email", async () => {
    const repository = new UsersRepository(db);

    const email = uniqueEmail("unique");

    await repository.create({ email, displayName: "First", passwordHash: "hash" });

    await expect(
      repository.create({ email, displayName: "Second", passwordHash: "hash" }),
    ).rejects.toThrow();
  });

  it("updates and deletes a user", async () => {
    const repository = new UsersRepository(db);

    const created = await repository.create({
      email: uniqueEmail("mutable"),
      displayName: "Before",
      passwordHash: "hash",
    });

    const updated = await repository.updateDisplayName(created.id, "After");
    expect(updated?.displayName).toBe("After");

    expect(await repository.delete(created.id)).toBe(true);
    expect(await repository.findById(created.id)).toBeUndefined();
  });

  it("lists and counts users", async () => {
    const repository = new UsersRepository(db);

    await repository.create({
      email: uniqueEmail("listed"),
      displayName: "Listed",
      passwordHash: "hash",
    });

    const all = await repository.list(100);
    expect(all.length).toBeGreaterThan(0);

    const active = await repository.list(100, "active");
    expect(active.every((user) => user.status === "active")).toBe(true);

    const count = await repository.count();
    expect(count).toBe(all.length);
  });
});
