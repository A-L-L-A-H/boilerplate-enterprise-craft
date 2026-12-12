#!/usr/bin/env node
/**
 * Scaffold a Craft module.
 *
 * The generated files are deterministic: the same module name always
 * produces the same output. That matters for automation — an agent can
 * scaffold a module and diff the result against the template without
 * guessing what the platform expects.
 *
 * Usage:
 *   node scripts/module-scaffold.mjs <module-id> [--lang ts|go|py|rs] [--dir <path>]
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const ID_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

/**
 * Parse the command line arguments.
 *
 * @param {string[]} argv
 * @returns {{ id: string, lang: string, dir: string }}
 */
function parseArgs(argv) {
  const positional = [];
  let lang = "ts";
  let dir = join(root, "modules");

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--lang") {
      lang = argv[index + 1];
      index += 1;
    } else if (argument === "--dir") {
      dir = resolve(argv[index + 1]);
      index += 1;
    } else {
      positional.push(argument);
    }
  }

  const id = positional[0];
  if (!id) {
    throw new Error("module id is required: node scripts/module-scaffold.mjs <module-id>");
  }
  if (!ID_PATTERN.test(id)) {
    throw new Error(`module id "${id}" must be lower kebab-case`);
  }
  if (!["ts", "go", "py", "rs"].includes(lang)) {
    throw new Error(`unsupported language "${lang}"; expected one of ts, go, py, rs`);
  }

  return { id, lang, dir };
}

/**
 * Render the manifest for a module.
 *
 * @param {string} id
 * @returns {string}
 */
function manifestTemplate(id) {
  return `# Craft module manifest.
#
# The manifest is the whole contract: what the module provides, what it
# needs and the objectives it is held to. Validate it with:
#
#   make module validate

id: ${id}
version: 0.1.0
platform: ">=0.1.0"
description: The ${id} module.

maintainers:
  - name: Craft Platform Team
    email: platform@craft.local

provides:
  - http.routes

# Modules listed here are registered before this one.
requires: []

config:
  - key: ${id.toUpperCase().replace(/-/g, "_")}_ENABLED
    type: boolean
    default: true
    description: Whether the ${id} module is enabled.

slo:
  availability:
    target: 0.999
    window: 30d
  latency:
    target: 0.99
    threshold_ms: 250

routes:
  - method: get
    path: /v1/${id}
    operation_id: list${id.replace(/-(.)/g, (_, c) => c.toUpperCase())}
    auth: true
    scopes:
      - ${id}:read

tables:
  - name: ${id.replace(/-/g, "_")}
    description: Records owned by the ${id} module.
`;
}

const templates = {
  ts: (id) => ({
    "module.ts": `import { defineModule } from "@craft/module-sdk";
import type { ModuleRequest, ModuleResponse } from "@craft/module-sdk";

import manifest from "./manifest.yaml" with { type: "yaml" };

/**
 * Handles a request routed to this module.
 */
async function handle(request: ModuleRequest): Promise<ModuleResponse> {
  if (request.path === "/") {
    return {
      status: 200,
      headers: { "content-type": "application/json" },
      body: { module: manifest.id, path: request.path },
    };
  }

  return {
    status: 404,
    headers: { "content-type": "application/json" },
    body: { code: "NOT_FOUND", message: \`No route for \${request.path}\` },
  };
}

export default defineModule({
  manifest,
  routes: {
    "/": handle,
  },
  register(context) {
    context.logger.info("module registered", { module: context.moduleId });
  },
});
`,
    "module.test.ts": `import { describe, expect, it } from "vitest";

import { ModuleRegistry } from "@craft/module-sdk";

import module from "./module.js";

describe("${id} module", () => {
  it("registers under its own id", () => {
    const registry = new ModuleRegistry();
    registry.register(module);

    expect(registry.get(manifest_id())).toBeDefined();
  });

  it("answers the collection route", async () => {
    const registry = new ModuleRegistry();
    registry.register(module);

    const matched = registry.match(\`/\${manifest_id()}\`);
    expect(matched).toBeDefined();

    const response = await matched!.handler({
      method: "GET",
      path: "/",
      query: {},
      body: undefined,
      headers: {},
    });

    expect(response.status).toBe(200);
  });
});

function manifest_id(): string {
  return "${id}";
}
`,
  }),

  go: (id) => ({
    "module.go": `package modules

import (
	"context"
	"net/http"

	"github.com/craft/mono/apps/api-go/internal/module"
)

// Definition is the \${id} module.
func Definition() module.Definition {
	return module.Definition{
		Manifest: module.Manifest{
			ID:       "\${id}",
			Version:  "0.1.0",
			Platform: ">=0.1.0",
			Provides: []module.Capability{module.CapabilityHTTPRoutes},
		},
		Routes: map[string]module.Handler{
			"/": func(ctx context.Context, request module.Request) (module.Response, error) {
				return module.Response{
					Status:  http.StatusOK,
					Headers: map[string]string{"content-type": "application/json"},
					Body:    map[string]any{"module": "\${id}", "path": request.Path},
				}, nil
			},
		},
		Register: func(ctx context.Context, c module.Context) error {
			c.Logger.Info("module registered")
			return nil
		},
	}
}
`,
    "module_test.go": `package modules

import (
	"context"
	"testing"

	"github.com/craft/mono/apps/api-go/internal/module"
)

func Test\${id.replace(/(^|-)([a-z])/g, (_, sep, c) => sep + string(c-32))}Registers(t *testing.T) {
	registry := module.NewRegistry()

	if err := registry.Register(Definition()); err != nil {
		t.Fatalf("register: %v", err)
	}

	registered, ok := registry.Get("\${id}")
	if !ok {
		t.Fatal("expected the module to be registered")
	}
	if registered.Manifest.ID != "\${id}" {
		t.Fatalf("expected id \${id}, got %q", registered.Manifest.ID)
	}
}

func Test\${id.replace(/(^|-)([a-z])/g, (_, sep, c) => sep + string(c-32))}AnswersCollection(t *testing.T) {
	registry := module.NewRegistry()
	_ = registry.Register(Definition())

	handler, _, ok := registry.Match("/\${id}")
	if !ok {
		t.Fatal("expected a route match")
	}

	response, err := handler(context.Background(), module.Request{Method: "GET", Path: "/"})
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if response.Status != 200 {
		t.Fatalf("expected status 200, got %d", response.Status)
	}
}
`,
  }),

  py: (id) => ({
    "module.py": `"""The ${id} module."""

from __future__ import annotations

from craft_worker.module import Capability, Manifest
from craft_worker.module.registry import Definition, ModuleContext, Request, Response

MANIFEST = Manifest(
    id="${id}",
    version="0.1.0",
    platform=">=0.1.0",
    provides=[Capability.HTTP_ROUTES],
)


async def handle(request: Request) -> Response:
    """Handle a request routed to this module."""
    if request.path == "/":
        return Response(
            status=200,
            headers={"content-type": "application/json"},
            body={"module": MANIFEST.id, "path": request.path},
        )

    return Response(
        status=404,
        headers={"content-type": "application/json"},
        body={"code": "NOT_FOUND", "message": f"No route for {request.path}"},
    )


def register(context: ModuleContext) -> None:
    """Called once when the module is registered."""
    if context.logger is not None:
        context.logger.info("module registered")


def definition() -> Definition:
    """Build the module definition."""
    return Definition(
        manifest=MANIFEST,
        routes={"/": handle},
        register=register,
    )
`,
    "test_module.py": `"""Tests for the ${id} module."""

from __future__ import annotations

import pytest

from craft_worker.module.registry import Registry, Request

from craft_worker.modules.${id.replace(/-/g, "_")}.module import definition


@pytest.mark.asyncio
async def test_registers_under_its_own_id() -> None:
    registry = Registry()
    registry.register(definition())

    assert registry.get("${id}") is not None


@pytest.mark.asyncio
async def test_answers_the_collection_route() -> None:
    registry = Registry()
    registry.register(definition())

    matched = registry.match("/${id}")
    assert matched is not None

    handler, _registered = matched
    response = await handler(Request(method="GET", path="/"))

    assert response.status == 200
`,
  }),

  rs: (id) => ({
    "module.rs": `//! The ${id} module.

use std::collections::BTreeMap;

use craft_lib_rs::module::{Capability, Definition, Handler, Manifest, ModuleContext, Request, Response};

/// The manifest of the ${id} module.
pub fn manifest() -> Manifest {
    Manifest {
        id: "${id}".to_owned(),
        version: "0.1.0".to_owned(),
        platform: ">=0.1.0".to_owned(),
        provides: vec![Capability::HttpRoutes],
        requires: vec![],
        description: Some("The ${id} module.".to_owned()),
        maintainers: vec![],
        config: vec![],
        slo: None,
        routes: vec![],
        tables: vec![],
        jobs: vec![],
        events: vec![],
    }
}

/// Handles a request routed to this module.
struct Handle;

impl Handler for Handle {
    fn handle(&self, request: Request) -> Response {
        if request.path == "/" {
            return Response {
                status: 200,
                headers: BTreeMap::from([("content-type".to_owned(), "application/json".to_owned())]),
                body: Some(serde_json::json!({"module": "${id}", "path": request.path})),
            };
        }

        Response {
            status: 404,
            headers: BTreeMap::from([("content-type".to_owned(), "application/json".to_owned())]),
            body: Some(serde_json::json!({"code": "NOT_FOUND"})),
        }
    }
}

/// Build the module definition.
pub fn definition() -> Definition {
    let mut definition = Definition::new(manifest());
    definition.routes.insert("/".to_owned(), Box::new(Handle));
    definition
}

/// Called once when the module is registered.
pub fn register(context: &ModuleContext) {
    tracing::info!(module = %context.module_id, "module registered");
}
`,
  }),
};

/**
 * Scaffold the module.
 */
async function main() {
  const { id, lang, dir } = parseArgs(process.argv.slice(2));
  const moduleDir = join(dir, id);

  await mkdir(moduleDir, { recursive: true });
  await writeFile(join(moduleDir, "manifest.yaml"), manifestTemplate(id), "utf8");

  const files = templates[lang](id);
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(moduleDir, name), content, "utf8");
  }

  console.log(`Scaffolded module "${id}" (${lang}) in ${moduleDir}`);
  console.log(`  manifest.yaml`);
  for (const name of Object.keys(files)) {
    console.log(`  ${name}`);
  }
  console.log("");
  console.log("Next: make module validate");
}

await main();
