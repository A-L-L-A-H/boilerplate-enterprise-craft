import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { connect, type Database } from "./db/client.js";
import { reconcile } from "./db/reconcile.generated.js";
import { UsersService } from "./users.service.js";

const DATABASE_URL =
  process.env["TEST_DATABASE_URL"] ??
  "postgres://craft:craft@localhost:5432/craft?sslmode=disable";

let db: Database;
let close: () => Promise<void>;
let service: UsersService;

beforeAll(async () => {
  const connection = connect(DATABASE_URL);
  db = connection.db;
  close = connection.close;

  await reconcile(db);
  service = new UsersService(db);
});

afterAll(async () => {
  await close();
});

/**
 * Build an email that is unique to this run.
 *
 * A row left behind by an earlier run must not cause a conflict.
 */
function uniqueEmail(prefix: string): string {
  return `test-${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`;
}

describe("UsersService", () => {
  it("creates a user and reads it back", async () => {
    const email = uniqueEmail("ada");

    const created = await service.create({ email, displayName: "Ada Lovelace" });

    expect(created.id).toBeTruthy();
    expect(created.email).toBe(email);
    expect(created.displayName).toBe("Ada Lovelace");
    expect(created.status).toBe("active");

    const found = await service.findOne(created.id);
    expect(found.email).toBe(email);
  });

  it("refuses a duplicate email", async () => {
    const email = uniqueEmail("duplicate");

    await service.create({ email, displayName: "First" });

    await expect(service.create({ email, displayName: "Second" })).rejects.toThrow();
  });

  it("refuses a payload that fails validation", async () => {
    await expect(
      service.create({ email: "not-an-email", displayName: "Nobody" }),
    ).rejects.toThrow();
  });

  it("finds a user by email", async () => {
    const email = uniqueEmail("grace");

    await service.create({ email, displayName: "Grace Hopper" });

    const found = await service.findByEmail(email);
    expect(found?.displayName).toBe("Grace Hopper");
  });

  it("lists users and reports the total", async () => {
    await service.create({ email: uniqueEmail("listed"), displayName: "Listed" });

    const { users, totalSize } = await service.findAll(100);

    expect(users.length).toBeGreaterThan(0);
    expect(totalSize).toBe(users.length);
  });

  it("removes a user", async () => {
    const created = await service.create({
      email: uniqueEmail("mutable"),
      displayName: "Mutable",
    });

    await service.remove(created.id);

    await expect(service.findOne(created.id)).rejects.toThrow();
  });
});
