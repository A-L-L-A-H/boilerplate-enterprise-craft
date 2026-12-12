import { describe, expect, it } from "vitest";

import { parseManifest } from "./parse.js";
import { resolveOrder, DependencyError } from "./resolve.js";
import { validateManifest } from "./validate.js";

const validManifest = {
  id: "users",
  version: "1.0.0",
  platform: ">=0.1.0",
  provides: ["http.routes", "db.tables"],
};

describe("validateManifest", () => {
  it("accepts a minimal manifest", () => {
    const result = validateManifest(validManifest);
    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
  });

  it("rejects a non-mapping manifest", () => {
    expect(validateManifest("not a manifest").valid).toBe(false);
    expect(validateManifest([]).valid).toBe(false);
    expect(validateManifest(null).valid).toBe(false);
  });

  it("requires id, version, platform and provides", () => {
    const result = validateManifest({});
    const paths = result.issues.map((issue) => issue.path);
    expect(paths).toContain("id");
    expect(paths).toContain("version");
    expect(paths).toContain("platform");
    expect(paths).toContain("provides");
  });

  it("rejects an id that is not kebab-case", () => {
    const result = validateManifest({ ...validManifest, id: "Users_Module" });
    expect(result.valid).toBe(false);
    expect(result.issues.some((issue) => issue.rule === "id.format")).toBe(true);
  });

  it("rejects a version that is not semantic", () => {
    const result = validateManifest({ ...validManifest, version: "1.0" });
    expect(result.issues.some((issue) => issue.rule === "version.format")).toBe(true);
  });

  it("rejects an unknown capability", () => {
    const result = validateManifest({ ...validManifest, provides: ["http.routes", "telepathy"] });
    expect(result.issues.some((issue) => issue.rule === "provides.enum")).toBe(true);
  });

  it("rejects duplicate capabilities", () => {
    const result = validateManifest({ ...validManifest, provides: ["jobs", "jobs"] });
    expect(result.issues.some((issue) => issue.rule === "provides.uniqueItems")).toBe(true);
  });

  it("rejects a module that requires itself", () => {
    const result = validateManifest({ ...validManifest, requires: ["users"] });
    expect(result.issues.some((issue) => issue.rule === "requires.selfReference")).toBe(true);
  });

  it("rejects a duplicate route", () => {
    const result = validateManifest({
      ...validManifest,
      routes: [
        { method: "get", path: "/v1/users" },
        { method: "get", path: "/v1/users" },
      ],
    });
    expect(result.issues.some((issue) => issue.rule === "routes.uniqueItems")).toBe(true);
  });

  it("rejects a route path that does not start with a slash", () => {
    const result = validateManifest({
      ...validManifest,
      routes: [{ method: "get", path: "v1/users" }],
    });
    expect(result.issues.some((issue) => issue.rule === "routes.path")).toBe(true);
  });

  it("rejects a table name that is not snake case", () => {
    const result = validateManifest({
      ...validManifest,
      tables: [{ name: "UserAccounts" }],
    });
    expect(result.issues.some((issue) => issue.rule === "tables.name.format")).toBe(true);
  });

  it("rejects an SLO target outside the allowed range", () => {
    const result = validateManifest({
      ...validManifest,
      slo: {
        availability: { target: 0.5 },
        latency: { target: 0.99, threshold_ms: 250 },
      },
    });
    expect(result.issues.some((issue) => issue.rule === "slo.availability.range")).toBe(true);
  });

  it("rejects an invalid availability window", () => {
    const result = validateManifest({
      ...validManifest,
      slo: {
        availability: { target: 0.999, window: "30 days" },
        latency: { target: 0.99, threshold_ms: 250 },
      },
    });
    expect(result.issues.some((issue) => issue.rule === "slo.availability.window.format")).toBe(true);
  });

  it("rejects a config key that is not upper snake case", () => {
    const result = validateManifest({
      ...validManifest,
      config: [{ key: "maxSize", type: "integer" }],
    });
    expect(result.issues.some((issue) => issue.rule === "config.key.format")).toBe(true);
  });
});

describe("parseManifest", () => {
  it("parses a YAML manifest and applies defaults", () => {
    const manifest = parseManifest(`
id: users
version: 1.0.0
platform: ">=0.1.0"
provides:
  - http.routes
routes:
  - method: get
    path: /v1/users
`);

    expect(manifest.id).toBe("users");
    expect(manifest.requires).toEqual([]);
    expect(manifest.routes[0]?.auth).toBe(true);
    expect(manifest.routes[0]?.scopes).toEqual([]);
  });

  it("throws with a readable report for an invalid manifest", () => {
    expect(() => parseManifest("id: Bad_Id\nversion: 1.0.0\n")).toThrow(/manifest validation failed/);
  });

  it("throws for malformed YAML", () => {
    expect(() => parseManifest("id: [unclosed")).toThrow(/not valid YAML/);
  });
});

describe("resolveOrder", () => {
  const module = (id: string, requires: string[] = []) => ({
    id,
    version: "1.0.0",
    platform: ">=0.1.0",
    description: undefined,
    maintainers: [],
    provides: ["http.routes" as const],
    requires,
    config: [],
    slo: undefined,
    routes: [],
    tables: [],
    jobs: [],
    events: [],
  });

  it("returns modules in dependency order", () => {
    const ordered = resolveOrder([module("c", ["b"]), module("b", ["a"]), module("a")]);
    expect(ordered.map((m) => m.id)).toEqual(["a", "b", "c"]);
  });

  it("keeps independent modules in their original relative order", () => {
    const ordered = resolveOrder([module("x"), module("y"), module("z")]);
    expect(ordered.map((m) => m.id)).toEqual(["x", "y", "z"]);
  });

  it("detects a dependency cycle", () => {
    expect(() => resolveOrder([module("a", ["b"]), module("b", ["a"])])).toThrow(DependencyError);
    expect(() => resolveOrder([module("a", ["b"]), module("b", ["a"])])).toThrow(/cycle detected/);
  });

  it("reports a missing dependency", () => {
    expect(() => resolveOrder([module("a", ["missing"])])).toThrow(/not registered/);
  });

  it("rejects duplicate module ids", () => {
    expect(() => resolveOrder([module("a"), module("a")])).toThrow(/duplicate module id/);
  });
});
