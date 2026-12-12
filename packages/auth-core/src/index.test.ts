import { describe, expect, it } from "vitest";

import {
  DEFAULT_AUTH_CONFIG,
  hasAllScopes,
  hasRole,
  hasScope,
  loadAuthConfig,
  normalisePath,
  principalFromClaims,
  scopesForRoles,
  scopesForRoute,
  ROLES,
} from "./index.js";
import { RateLimiter } from "./rate-limit.js";

describe("scopesForRoles", () => {
  it("expands the superuser role to every scope", () => {
    const scopes = scopesForRoles(["superuser"]);

    expect(scopes.length).toBe(Object.keys(ROLES.scopes).length);
    expect(scopes).toContain("users:write");
    expect(scopes).toContain("platform:admin");
  });

  it("expands a normal role to its own scopes", () => {
    const scopes = scopesForRoles(["viewer"]);

    expect(scopes).toContain("users:read");
    expect(scopes).not.toContain("users:write");
  });

  it("ignores an unknown role", () => {
    expect(scopesForRoles(["does-not-exist"])).toEqual([]);
  });

  it("unites the scopes of several roles", () => {
    const scopes = scopesForRoles(["viewer", "operator"]);

    expect(scopes).toContain("users:read");
    expect(scopes).toContain("jobs:write");
  });

  it("returns a sorted, de-duplicated list", () => {
    const scopes = scopesForRoles(["viewer", "viewer"]);

    expect(new Set(scopes).size).toBe(scopes.length);
    expect([...scopes].sort()).toEqual(scopes);
  });
});

describe("principalFromClaims", () => {
  it("builds a principal from the claims", () => {
    const principal = principalFromClaims({
      sub: "user-1",
      email: "ada@example.com",
      roles: ["viewer"],
    });

    expect(principal.subject).toBe("user-1");
    expect(principal.email).toBe("ada@example.com");
    expect(principal.roles).toEqual(["viewer"]);
    expect(principal.scopes).toContain("users:read");
  });

  it("unites the token's own scopes with the role scopes", () => {
    const principal = principalFromClaims({
      sub: "user-1",
      roles: ["viewer"],
      scopes: ["custom:scope"],
    });

    expect(principal.scopes).toContain("custom:scope");
    expect(principal.scopes).toContain("users:read");
  });

  it("handles a token with no roles", () => {
    const principal = principalFromClaims({ sub: "user-1" });

    expect(principal.roles).toEqual([]);
    expect(principal.scopes).toEqual([]);
  });
});

describe("hasScope", () => {
  const principal = principalFromClaims({ sub: "u", roles: ["viewer"] });

  it("accepts an empty requirement", () => {
    expect(hasScope(principal, "")).toBe(true);
  });

  it("accepts a held scope", () => {
    expect(hasScope(principal, "users:read")).toBe(true);
  });

  it("refuses a scope the principal does not hold", () => {
    expect(hasScope(principal, "users:delete")).toBe(false);
  });

  it("checks every scope of a requirement", () => {
    expect(hasAllScopes(principal, ["users:read"])).toBe(true);
    expect(hasAllScopes(principal, ["users:read", "users:delete"])).toBe(false);
  });
});

describe("hasRole", () => {
  it("checks the roles the principal holds", () => {
    const principal = principalFromClaims({ sub: "u", roles: ["admin"] });

    expect(hasRole(principal, "admin")).toBe(true);
    expect(hasRole(principal, "superuser")).toBe(false);
  });
});

describe("scopesForRoute", () => {
  it("finds the scopes of an exact route", () => {
    expect(scopesForRoute("GET", "/v1/users")).toEqual(["users:read"]);
    expect(scopesForRoute("POST", "/v1/users")).toEqual(["users:write"]);
  });

  it("finds the scopes of a route with a parameter", () => {
    expect(scopesForRoute("GET", "/v1/users/abc")).toEqual(["users:read"]);
    expect(scopesForRoute("DELETE", "/v1/users/abc")).toEqual(["users:delete"]);
  });

  it("finds a route with a trailing slash", () => {
    expect(scopesForRoute("GET", "/v1/users/")).toEqual(["users:read"]);
  });

  it("returns nothing for a route the catalogue does not describe", () => {
    expect(scopesForRoute("GET", "/v1/unknown")).toEqual([]);
  });

  it("describes the login route as open", () => {
    expect(scopesForRoute("POST", "/v1/auth/login")).toEqual([]);
  });
});

describe("normalisePath", () => {
  it("removes the query string", () => {
    expect(normalisePath("/v1/users?page=2")).toBe("/v1/users");
  });

  it("removes a trailing slash", () => {
    expect(normalisePath("/v1/users/")).toBe("/v1/users");
  });

  it("keeps the root path", () => {
    expect(normalisePath("/")).toBe("/");
  });
});

describe("loadAuthConfig", () => {
  it("applies the defaults", () => {
    const config = loadAuthConfig({});

    expect(config.issuer).toBe(DEFAULT_AUTH_CONFIG.issuer);
    expect(config.accessTokenTtlSeconds).toBe(DEFAULT_AUTH_CONFIG.accessTokenTtlSeconds);
    expect(config.rateLimitPerMinute).toBe(DEFAULT_AUTH_CONFIG.rateLimitPerMinute);
  });

  it("reads the environment", () => {
    const config = loadAuthConfig({
      AUTH_ISSUER: "https://idp.example.com",
      AUTH_AUDIENCE: "other-api",
      AUTH_RATE_LIMIT_PER_MINUTE: "600",
    });

    expect(config.issuer).toBe("https://idp.example.com");
    expect(config.audience).toBe("other-api");
    expect(config.rateLimitPerMinute).toBe(600);
  });

  it("rejects a value that is not a number", () => {
    expect(() => loadAuthConfig({ AUTH_RATE_LIMIT_PER_MINUTE: "many" })).toThrow(
      /must be an integer/,
    );
  });
});

describe("RateLimiter", () => {
  it("allows requests up to the limit", () => {
    const limiter = new RateLimiter(3, () => 0);

    expect(limiter.consume("a").allowed).toBe(true);
    expect(limiter.consume("a").allowed).toBe(true);
    expect(limiter.consume("a").allowed).toBe(true);
    expect(limiter.consume("a").allowed).toBe(false);
  });

  it("keeps a separate budget per key", () => {
    const limiter = new RateLimiter(1, () => 0);

    expect(limiter.consume("a").allowed).toBe(true);
    expect(limiter.consume("b").allowed).toBe(true);
    expect(limiter.consume("a").allowed).toBe(false);
  });

  it("refills as time passes", () => {
    let now = 0;
    const limiter = new RateLimiter(60, () => now);

    expect(limiter.consume("a").allowed).toBe(true);
    expect(limiter.consume("a").allowed).toBe(true);

    // A minute later the bucket is full again.
    now += 60_000;
    expect(limiter.consume("a").allowed).toBe(true);
  });

  it("reports the remaining budget", () => {
    const limiter = new RateLimiter(3, () => 0);

    expect(limiter.consume("a").remaining).toBe(2);
    expect(limiter.consume("a").remaining).toBe(1);
  });

  it("forgets a key", () => {
    const limiter = new RateLimiter(1, () => 0);

    expect(limiter.consume("a").allowed).toBe(true);
    expect(limiter.consume("a").allowed).toBe(false);

    limiter.forget("a");
    expect(limiter.consume("a").allowed).toBe(true);
  });

  it("prunes the buckets that have gone idle", () => {
    let now = 0;
    const limiter = new RateLimiter(60, () => now);

    limiter.consume("a");
    now += 120_000;

    expect(limiter.prune(60_000)).toBe(1);
  });
});
