import { describe, expect, it } from "vitest";

import { CreateUserSchema, UserSchema, UserStatus } from "./index.js";
import { loadServiceEnv, ServiceEnvSchema } from "./env.js";

describe("UserStatus", () => {
  it("accepts the documented statuses", () => {
    expect(UserStatus.parse("active")).toBe("active");
    expect(UserStatus.parse("suspended")).toBe("suspended");
    expect(UserStatus.parse("deleted")).toBe("deleted");
  });

  it("rejects an unknown status", () => {
    expect(UserStatus.safeParse("archived").success).toBe(false);
  });
});

describe("CreateUserSchema", () => {
  it("accepts a valid payload", () => {
    const result = CreateUserSchema.safeParse({
      email: "ada@example.com",
      displayName: "Ada Lovelace",
    });
    expect(result.success).toBe(true);
  });

  it("rejects an invalid email", () => {
    const result = CreateUserSchema.safeParse({ email: "not-an-email", displayName: "Ada" });
    expect(result.success).toBe(false);
  });

  it("rejects an empty display name", () => {
    const result = CreateUserSchema.safeParse({ email: "ada@example.com", displayName: "" });
    expect(result.success).toBe(false);
  });

  it("rejects a display name longer than 200 characters", () => {
    const result = CreateUserSchema.safeParse({
      email: "ada@example.com",
      displayName: "x".repeat(201),
    });
    expect(result.success).toBe(false);
  });
});

describe("UserSchema", () => {
  it("requires an RFC 3339 createdAt", () => {
    const result = UserSchema.safeParse({
      id: "user-1",
      email: "ada@example.com",
      displayName: "Ada",
      status: "active",
      createdAt: "not-a-date",
    });
    expect(result.success).toBe(false);
  });

  it("accepts a complete user", () => {
    const result = UserSchema.safeParse({
      id: "user-1",
      email: "ada@example.com",
      displayName: "Ada",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(result.success).toBe(true);
  });
});

describe("loadServiceEnv", () => {
  it("applies defaults when the environment is empty", () => {
    const env = loadServiceEnv({});
    expect(env.SERVICE_NAME).toBe("craft-service");
    expect(env.PORT).toBe(8090);
    expect(env.NODE_ENV).toBe("development");
  });

  it("coerces the port to a number", () => {
    const env = loadServiceEnv({ PORT: "9090" });
    expect(env.PORT).toBe(9090);
  });

  it("throws when the port is out of range", () => {
    expect(() => loadServiceEnv({ PORT: "70000" })).toThrow(/Invalid environment configuration/);
  });

  it("rejects an unknown deployment environment", () => {
    expect(() => loadServiceEnv({ DEPLOYMENT_ENVIRONMENT: "moon" })).toThrow(
      /Invalid environment configuration/,
    );
  });

  it("rejects a malformed OTLP endpoint", () => {
    expect(() => loadServiceEnv({ OTEL_EXPORTER_OTLP_ENDPOINT: "not a url" })).toThrow(
      /Invalid environment configuration/,
    );
  });
});

describe("ServiceEnvSchema", () => {
  it("is importable and parseable", () => {
    expect(ServiceEnvSchema.safeParse({}).success).toBe(true);
  });
});
