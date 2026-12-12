# Craft

Enterprise polyglot monorepo foundation — four languages, one repository, one
command interface.

## Stack

| Runtime | Version | Managed by          |
| ------- | ------- | ------------------- |
| Node    | 26.15.0 | mise / pnpm         |
| Bun     | 1.4.5   | mise                |
| Go      | 1.27.5  | mise                |
| Python  | 3.15    | mise / uv           |
| Rust    | 1.100.1 | mise / rustup       |

TypeScript uses **TypeScript 7** (the native compiler) with **oxlint/oxfmt** for
linting and formatting. These are complementary, not alternatives: TS 7
type-checks, oxlint lints.

## Layout

```
apps/
  api-ts/       NestJS 12 + Fastify + Prisma 7 + OpenTelemetry   (TypeScript)
  api-go/       chi v5 + slog + OpenTelemetry                    (Go)
  worker-py/    FastAPI 0.168 + structlog + OpenTelemetry         (Python)
  lib-rs/       axum 0.8.9 core library and service              (Rust)
packages/
  contracts-openapi/  OpenAPI 3.1 public contract
  contracts-proto/    Protobuf definitions + buf codegen
  db-contracts/      The declarative schema: one JSON source for all four ORMs
  module-manifest/    The module contract: JSON Schema, validator, dependency resolver
  module-sdk/         TypeScript module SDK and registry
  ts-config/          Shared tsconfig bases
  ts-logging/         pino + OpenTelemetry logger
  ts-utils/           Zod schemas and the environment contract
modules/              Scaffolded modules (created on demand)
infra/
  docker/      Multi-stage Dockerfiles, one per runtime
  compose/     Local development stack
  helm/        One chart per service
  terraform/   Reusable infrastructure modules
.github/workflows/  CI, security and release pipelines
```

## Quick start

```bash
make setup     # install toolchains and bootstrap every workspace
make build     # build all four languages
make test      # run every test suite
make lint      # lint every ecosystem
make ci        # the full pipeline: contracts -> build -> lint -> typecheck -> test
```

`make help` lists every target.

### Local development

```bash
make dev       # full stack in Docker Compose
make health    # check /healthz on every service
make down      # tear the stack down
```

The stack exposes: Postgres 17, Redis 8, an OpenTelemetry collector, Jaeger,
and the four services on ports 8080–8083. The host's Traefik picks the
services up through Docker labels, so `api-ts.localhost` resolves through
port 80.

### Native development

Run the services directly on the host when you do not want containers:

```bash
make dev-native   # prints the ports for each service
```

## Contracts

Two contracts define the platform's public surface:

- **REST** — `packages/contracts-openapi/openapi.yaml`, linted with
  Redocly. Breaking changes are detected against `main` in CI.
- **gRPC** — `packages/contracts-proto/proto/`, linted and
  breaking-checked with buf.

```bash
make gen               # regenerate protobuf code and bundle the OpenAPI spec
make contracts-lint    # lint both contracts
make contracts-diff    # detect breaking changes against main
```

Generated protobuf output for TypeScript and Python is not committed; the Go
output is, following Go conventions.

## Modules

A module is the unit of composition. It declares what it provides, what it
needs and the objectives it is held to in a single manifest, and the
platform does the rest: it resolves the load order, mounts the routes,
reconciles the database against the declared tables and derives the
alerting rules from the declared SLO.

```bash
make module-scaffold MODULE_ID=orders MODULE_LANG=ts
make module-validate   # every runtime judges the manifest
make module-parity     # all four runtimes judge it identically
```

The manifest is one contract, understood identically by all four runtimes.
The parity check runs a shared set of fixtures through every runtime and
asserts they produce the same verdict and the same rule identifiers — so a
manifest that passes in one service cannot fail in another.

See [`docs/modules/authoring.md`](docs/modules/authoring.md) for the full
contract and [`docs/adr/0002-orm-plugin-architecture.md`](docs/adr/0002-orm-plugin-architecture.md)
for the reasoning behind it.

## Persistence

The database schema is declared once, in a language-neutral form, and each
runtime translates it into its own ORM's schema objects:

| Runtime  | ORM                | Reconciliation                    |
| -------- | ------------------ | --------------------------------- |
| TypeScript | Drizzle 0.45.4  | `CREATE TABLE IF NOT EXISTS`      |
| Go      | Ent 0.14.6        | `client.Schema.Create`            |
| Python  | SQLAlchemy 2.1.10  | `MetaData.create_all`             |
| Rust    | SeaORM 1.1.20      | `Schema::create_table_from_entity` |

There are **no migration files**. A missing table is created, a missing
column is added, and nothing is dropped — so a service starts against an
empty database, and starts again against the same database without
changing it. Destructive changes stay a deliberate, separate operation.

Every query goes through the query builder, so values are always
parameterised. A CI check asserts that the application code contains no
hand-written SQL.

```bash
make db-generate   # regenerate the ORM adapters from the declaration
make db-lint       # assert no hand-written SQL
```

## Authentication

Every route except the probes requires a stateless bearer token, verified
against the identity provider's JWKS endpoint. No service holds a signing
key and no service shares a session.

The contract lives in `packages/auth-core/` and is implemented four times,
once per runtime, so the same token is accepted everywhere and the same
refusal is reported everywhere. The scope a route needs comes from the
shared catalogue, so the rules cannot drift between the services.

```bash
curl -sS -X POST http://localhost:8090/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"admin@craft.local","password":"<the password>"}'

curl -sS http://localhost:8090/v1/users \
  -H "authorization: Bearer <the access token>"
```

See [`docs/authentication.md`](docs/authentication.md) for the contract,
the roles and the scopes.

## Observability

Every service emits structured JSON logs and OpenTelemetry traces with W3C
`traceparent` propagation. The required resource attributes are
`service.name`, `service.version` and `deployment.environment`.

Every service exposes two probes:

| Endpoint   | Meaning                                                   |
| ---------- | --------------------------------------------------------- |
| `/healthz` | Liveness — the process can serve traffic                   |
| `/readyz`  | Readiness — downstream dependencies are reachable         |

Point `OTEL_EXPORTER_OTLP_ENDPOINT` at a collector to enable export. Without
it the SDK still starts, so local development needs no collector.

## Security

- Dependency scanning through Dependabot across all five ecosystems.
- Secret scanning with gitleaks.
- Filesystem and image scanning with Trivy.
- CycloneDX SBOM per service image, generated with Syft.
- Image signing with Cosign (keyless, OIDC).
- Multi-stage builds, non-root users, read-only root filesystems.

## Versioning

TypeScript packages version with [changesets](https://github.com/changesets/changesets).
Run `pnpm changeset` to describe a change, and the release workflow publishes
it.

## Adding a service

1. Create the service under `apps/<name>/` with its own language toolchain.
2. Register its Dockerfile in `infra/docker/` and its chart in
   `infra/helm/charts/<name>/`.
3. Add the service to `infra/compose/compose.yaml`.
4. Add a job to `.github/workflows/ci.yml`.
5. Add the build, test and lint steps to the `Makefile`.

The `Makefile` degrades gracefully: a missing toolchain skips only its own
ecosystem, so partial environments still work.
