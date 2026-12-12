import { describe, expect, it, vi } from "vitest";

import { createManifest, defineModule } from "./define.js";
import { ModuleRegistry } from "./registry.js";
import type { ModuleDefinition } from "./types.js";

function manifest(id: string, requires: string[] = []) {
  return createManifest({
    id,
    version: "1.0.0",
    platform: ">=0.1.0",
    provides: ["http.routes"],
    requires,
  });
}

function module(
  id: string,
  requires: string[] = [],
  routes: ModuleDefinition["routes"] = {},
): ModuleDefinition {
  return defineModule({ manifest: manifest(id, requires), routes });
}

describe("defineModule", () => {
  it("accepts a valid module", () => {
    expect(() => module("users")).not.toThrow();
  });

  it("rejects an invalid manifest at definition time", () => {
    expect(() =>
      defineModule({ manifest: { id: "Bad_Id" } as never }),
    ).toThrow(/invalid manifest/);
  });
});

describe("ModuleRegistry", () => {
  it("registers modules in dependency order regardless of insertion order", () => {
    const registry = new ModuleRegistry();
    registry.register(module("c", ["b"]));
    registry.register(module("b", ["a"]));
    registry.register(module("a"));

    expect(registry.resolveOrder().map((m) => m.manifest.id)).toEqual(["a", "b", "c"]);
  });

  it("initialises modules in dependency order", async () => {
    const order: string[] = [];
    const registry = new ModuleRegistry();

    registry.register(
      defineModule({
        manifest: manifest("c", ["b"]),
        register: () => {
          order.push("c");
        },
      }),
    );
    registry.register(
      defineModule({
        manifest: manifest("b", ["a"]),
        register: () => {
          order.push("b");
        },
      }),
    );
    registry.register(
      defineModule({
        manifest: manifest("a"),
        register: () => {
          order.push("a");
        },
      }),
    );

    await registry.start();

    expect(order).toEqual(["a", "b", "c"]);
  });

  it("disposes already-started modules when one fails to initialise", async () => {
    const disposed: string[] = [];
    const registry = new ModuleRegistry();

    registry.register(
      defineModule({
        manifest: manifest("good"),
        register: () => {},
        dispose: () => {
          disposed.push("good");
        },
      }),
    );
    registry.register(
      defineModule({
        manifest: manifest("bad", ["good"]),
        register: () => {
          throw new Error("boom");
        },
      }),
    );

    await expect(registry.start()).rejects.toThrow("boom");
    expect(disposed).toEqual(["good"]);
  });

  it("rejects a duplicate module id", () => {
    const registry = new ModuleRegistry();
    registry.register(module("users"));
    expect(() => registry.register(module("users"))).toThrow(/already registered/);
  });

  it("routes a request to the owning module", async () => {
    const registry = new ModuleRegistry();
    registry.register(
      module("users", [], {
        "/": () => ({ status: 200, headers: {}, body: { module: "users" } }),
        "/42": () => ({ status: 200, headers: {}, body: { module: "users", id: 42 } }),
      }),
    );

    const matched = registry.match("/users/42");

    expect(matched?.module.manifest.id).toBe("users");
    const response = await matched!.handler({ method: "GET", path: "/42", query: {}, body: undefined, headers: {} });
    expect(response.body).toEqual({ module: "users", id: 42 });
  });

  it("prefers the longest matching route", async () => {
    const registry = new ModuleRegistry();
    registry.register(
      module("users", [], {
        "/": () => ({ status: 200, headers: {}, body: "root" }),
        "/42": () => ({ status: 200, headers: {}, body: "specific" }),
      }),
    );

    const matched = registry.match("/users/42");
    const response = await matched!.handler({ method: "GET", path: "/42", query: {}, body: undefined, headers: {} });

    expect(response.body).toBe("specific");
  });

  it("returns nothing for an unknown prefix", () => {
    const registry = new ModuleRegistry();
    registry.register(module("users", [], { "/": () => ({ status: 200, headers: {} }) }));

    expect(registry.match("/unknown/thing")).toBeUndefined();
  });

  it("collects tables and rejects a collision between modules", () => {
    const registry = new ModuleRegistry();
    registry.register(
      defineModule({ manifest: manifest("a"), tables: { shared: { kind: "table" } } }),
    );
    registry.register(
      defineModule({ manifest: manifest("b"), tables: { shared: { kind: "table" } } }),
    );

    expect(() => registry.tables()).toThrow(/declared by both/);
  });

  it("collects jobs and events", () => {
    const registry = new ModuleRegistry();
    registry.register(
      defineModule({
        manifest: manifest("a"),
        jobs: { "cleanup": () => {} },
        events: { "users.created": () => {} },
      }),
    );

    expect(registry.jobs().has("cleanup")).toBe(true);
    expect(registry.events().has("users.created")).toBe(true);
  });

  it("publishes an event to the subscribing module", async () => {
    const handler = vi.fn();
    const registry = new ModuleRegistry();
    registry.register(
      defineModule({
        manifest: manifest("a"),
        events: { "users.created": handler },
      }),
    );

    await registry.publish("users.created", { id: "1" });

    expect(handler).toHaveBeenCalledOnce();
  });

  it("stops modules in reverse dependency order", async () => {
    const order: string[] = [];
    const registry = new ModuleRegistry();

    registry.register(
      defineModule({
        manifest: manifest("b", ["a"]),
        dispose: () => {
          order.push("b");
        },
      }),
    );
    registry.register(
      defineModule({
        manifest: manifest("a"),
        dispose: () => {
          order.push("a");
        },
      }),
    );

    await registry.stop();

    expect(order).toEqual(["b", "a"]);
  });

  it("resolves configuration for each module", () => {
    const registry = new ModuleRegistry({
      resolveConfig: (m) => ({ id: m.id }),
    });
    registry.register(module("users"));

    expect(registry.get("users")?.context.config).toEqual({ id: "users" });
  });
});
