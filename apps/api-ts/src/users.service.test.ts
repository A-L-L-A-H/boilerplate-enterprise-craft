import { describe, expect, it } from "vitest";

import { UsersService } from "./users.service.js";

describe("UsersService", () => {
  it("creates a user with an id and timestamps", () => {
    const service = new UsersService();

    const user = service.create({ email: "ada@example.com", displayName: "Ada" });

    expect(user.id).toBeTruthy();
    expect(user.email).toBe("ada@example.com");
    expect(user.status).toBe("active");
    expect(user.createdAt).toBeTruthy();
  });

  it("rejects a duplicate email", () => {
    const service = new UsersService();
    service.create({ email: "ada@example.com", displayName: "Ada" });

    expect(() => service.create({ email: "ada@example.com", displayName: "Ada Again" })).toThrow();
  });

  it("finds a user by id", () => {
    const service = new UsersService();
    const created = service.create({ email: "ada@example.com", displayName: "Ada" });

    const found = service.findOne(created.id);

    expect(found.id).toBe(created.id);
  });

  it("throws when the user does not exist", () => {
    const service = new UsersService();

    expect(() => service.findOne("missing")).toThrow(/No user with id missing/);
  });

  it("removes a user", () => {
    const service = new UsersService();
    const created = service.create({ email: "ada@example.com", displayName: "Ada" });

    service.remove(created.id);

    expect(() => service.findOne(created.id)).toThrow();
  });

  it("lists users and reports the total", () => {
    const service = new UsersService();
    service.create({ email: "a@example.com", displayName: "A" });
    service.create({ email: "b@example.com", displayName: "B" });

    const { users, totalSize } = service.findAll(50);

    expect(users).toHaveLength(2);
    expect(totalSize).toBe(2);
  });

  it("respects the page size limit", () => {
    const service = new UsersService();
    service.create({ email: "a@example.com", displayName: "A" });
    service.create({ email: "b@example.com", displayName: "B" });

    const { users } = service.findAll(1);

    expect(users).toHaveLength(1);
  });
});
