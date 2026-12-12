# ADR 0002 — ORM, plug-in architecture and self-synchronising schema

- **Status**: Accepted
- **Date**: 2026-12-12

## Context

The foundation in ADR 0001 established the build, test and delivery pipeline
but left four gaps that a production platform cannot leave open:

1. **No authentication.** Every endpoint is publicly reachable. The public
   OpenAPI contract already declares a `bearerAuth` security scheme, so the
   contract and the implementation disagree.
2. **No persistence.** Each service keeps state in an in-memory map, so a
   restart loses data and no service can be scaled horizontally.
3. **No integration tests.** The test suites are unit tests per language;
   nothing exercises a request across a service boundary.
4. **No SLOs.** OpenTelemetry spans are exported, but nothing consumes them:
   there are no metrics, no error budgets and no alerts.

Two additional requirements shape this ADR:

- **ORM over hand-written SQL.** Queries must be parameterised by
  construction so SQL injection is structurally impossible.
- **Plug-and-play modules.** Capability should be added by dropping a module
  into the platform, the way Odoo adds business apps, rather than by editing
  the core of every service.
- **Self-synchronising schema.** Modules declare the tables they need and
  the platform reconciles the database to that declaration, so a module
  needs no migration files and no coordination with the deployment pipeline.

## Decision

### 1. A query builder, not an ORM with a code-generation step

The requirement "no migration files" rules out ORM generators that require
a migration directory in version control. The chosen approach in each
ecosystem is a runtime schema API: the module declares its tables in code,
and the platform reconciles the live database against that declaration at
start-up.

| Ecosystem | Library                     | Schema reconciliation                       |
| --------- | --------------------------- | ------------------------------------------- |
| TypeScript | Drizzle ORM 0.45.4         | `drizzle-kit push`                          |
| Go         | Ent 0.14.6                 | `client.Schema.Create(ctx)`                 |
| Python     | SQLAlchemy 2.1.10          | `MetaData.create_all(engine)`                |
| Rust       | SeaORM 2.0.4                | `Schema::new(db).create_table_from_entity()` |

All four are query builders with parameter binding, so no query string is
ever assembled from user input. All four expose a runtime schema API rather
than only a migration generator, which is what makes the no-migration-file
requirement achievable.

`prisma db push` was evaluated and rejected: Prisma generates a client from
`schema.prisma` and keeps the schema outside the application code, which
splits a module's data definition across two files and works against the
"a module declares everything it needs" goal. Drizzle keeps the table
definition next to the code that uses it.

The reconciliation is **additive and idempotent**: missing tables are
created and missing columns are added, but nothing is dropped. A module can
be added to a running platform without a coordinated deploy. Destructive
changes remain an explicit, separate operation.

### 2. Modules are the unit of composition

A module is a self-contained unit with a manifest, contributing routes,
tables, background jobs and event handlers:

```
modules/
  users/
    manifest.yaml        # id, version, capabilities, dependencies
    schema.ts            # table declarations
    routes.ts            # HTTP handlers
    register.ts          # the module's entrypoint
```

Modules are discovered and registered through an explicit registry at
start-up rather than through language-specific plugin mechanisms. The
registry reads a manifest, resolves the declared dependencies in topological
order, and mounts each module's routes under the module's own prefix.

Why an explicit registry instead of a language-native plugin loader:

- **Go** plugin loading (`go-plugin`, `hashicorp`) requires every plugin to
  be built against the exact same Go toolchain and dependency versions as
  the host. That breaks whenever a dependency is upgraded.
- **Rust** dynamic loading (`wasmtime`) is available and is the right tool
  for untrusted or independently-versioned extensions, but it adds a
  WebAssembly toolchain requirement to every module.
- **Python** entry points and **Node** dynamic imports are natural, but they
  produce different loading semantics per language, so a module written for
  one service could not move to another.

A declarative manifest is the one contract all four languages can honour
identically. Modules are loaded in-process and are therefore trusted code:
the registry enforces the manifest contract and the ordering, not a
sandbox.

### 3. Authentication is a shared capability, not per-service code

JWT validation against a JWKS endpoint is implemented once per ecosystem and
exposed as a middleware:

| Ecosystem | Library              | Notes                                    |
| --------- | -------------------- | ---------------------------------------- |
| TypeScript | `jose` 6.3.1        | JWKS remote key set, key rotation handled |
| Go       | `lestrrat-go/jwx` 3.5.1 | JWKS cache with refresh                 |
| Python   | `PyJWT` 2.15.1       | `PyJWKClient` with cache                |
| Rust     | `jsonwebtoken` 12.0.0 | JWK set decoded at start-up            |

Each service validates the token itself and rejects it before the request
reaches a handler. There is no shared session store, so services scale
independently. The JWKS cache refreshes on an unknown `kid`, so key rotation
does not require a restart.

Rate limiting is applied at the edge (per environment, in the ingress layer)
and per service (a token bucket keyed by subject claim), so a single client
cannot exhaust one service's capacity.

### 4. SLOs are expressed as contracts, checked continuously

Each service declares its SLO in a manifest:

```yaml
slo:
  availability:
    target: 0.999
    window: 30d
  latency:
    target: 0.99
    threshold: 250ms
```

The platform derives the alerting rules from these declarations, so a service
cannot forget to define its own objectives. Prometheus scrapes the metrics
endpoint of every service; the OpenTelemetry collector continues to carry
traces and distributes metrics.

## Consequences

### Positive

- SQL injection is structurally impossible: every query is parameterised by
  the query builder.
- Adding a module needs no migration file, no pipeline change and no
  coordinated deploy.
- The public contract and the implementation agree on authentication.
- SLOs are reviewable in the same place as the module they describe, and
  alerting cannot silently drift from the declared objectives.
- Integration tests can run against the real stack, so contract
  conformance is verified rather than assumed.

### Negative

- Four query-builder APIs rather than one. A module written in one language
  uses the idioms of that language's builder. The shared contract is the
  manifest and the HTTP/gRPC surface, not the persistence API.
- Schema reconciliation at start-up needs a database user with DDL rights in
  development. In production that role should be separated from the
  application role; the platform runs reconciliation as a job, not as part
  of the service's own start-up.
- Runtime schema reconciliation cannot express every change. Complex
  migrations — data backfills, column rewrites, index changes on large
  tables — still need an explicit, reviewed operation. The additive path is
  automated; the destructive path stays deliberate.
- In-process modules are trusted code. A module can reach anything the host
  process can. The isolation boundary is the manifest contract, not a
  sandbox.

### Neutral

- The manifest format is a new contract the platform owns. It is versioned
  independently of the service code, so a module can target a specific
  platform version.
