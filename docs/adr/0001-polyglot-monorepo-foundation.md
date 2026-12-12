# ADR 0001 — Polyglot monorepo foundation

- **Status**: Accepted
- **Date**: 2026-12-12

## Context

The Craft platform needs to host services written in TypeScript, Go, Python and
Rust in a single repository. Each language has its own build system, test
runner and dependency manager. Without a shared foundation, the repository
drifts into four unrelated build setups that contributors cannot reason about
as one project.

A second constraint shaped the decision: the primary development host is a
virtualised x86 machine without AVX support. The fastest modern JavaScript
tooling (oxlint, oxfmt, Biome) ships native binaries compiled with AVX2 and
crashes with SIGILL on such a CPU.

## Decision

### One repository, four toolchains

The repository is a monorepo containing four services, each with the native
toolchain for its language:

| Service     | Language   | Build system      | Tests        |
| ----------- | ---------- | ----------------- | ------------ |
| `api-ts`    | TypeScript | Turborepo + pnpm  | Vitest       |
| `api-go`    | Go         | `go.work`         | `go test`    |
| `worker-py` | Python     | uv                 | pytest       |
| `lib-rs`    | Rust       | Cargo workspace    | `cargo test` |

### Make as the universal entrypoint

`make` is the single interface contributors and CI scripts use. It aggregates
the per-language toolchains behind one set of targets (`build`, `test`,
`lint`, `typecheck`, `ci`). Every target probes for its toolchain and skips
that ecosystem with a clear message when the tool is absent, so partial
environments remain usable.

Turborepo handles the TypeScript subgraph only. It is the best fit for
JavaScript dependency-graph caching, but it has no equivalent in Go, Python or
Rust, and forcing all four languages through one orchestrator would mean
pretending their build models are the same.

### TypeScript 7 with a portable lint fallback

TypeScript 7 is the native (Go) compiler and is used for every build and
type-check. `oxlint`/`oxfmt` are the preferred linters because they are
substantially faster, but their native binaries require AVX2.

`scripts/lint-ts.mjs` probes the native linter once at start-up. If the CPU
cannot execute it, the script falls back to ESLint with the equivalent rule
set from `@craft/eslint-config`. This keeps the pipeline working on hosts
without AVX while retaining the fast path everywhere else.

`@craft/eslint-config` is a separate workspace package that pins TypeScript 6
as its own dependency. typescript-eslint resolves `typescript` through its
peer dependency and refuses to run against the TypeScript 7 API, so isolating
it in its own package avoids the conflict without downgrading the compiler
the rest of the repository uses.

### Contracts are versioned artefacts, not shared code

Two contracts define the platform's public surface:

- `packages/contracts-openapi/openapi.yaml` — the REST contract, linted with
  Redocly and diffed against `main` to detect breaking changes.
- `packages/contracts-proto/proto/` — the gRPC contract, linted and
  breaking-checked with buf.

Generated code is not shared across languages. Each language has its own
generated output following its ecosystem conventions: Go output is committed,
TypeScript and Python output is regenerated during the build.

## Consequences

### Positive

- One command surface for four languages; contributors learn one workflow.
- Partial environments work: a missing toolchain skips only its ecosystem.
- The lint fallback keeps the pipeline green on hosts without AVX.
- Breaking contract changes are blocked in CI before merge.
- Each service keeps the tooling its language community actually uses.

### Negative

- Four dependency trees and four lockfiles to maintain.
- The lint engine differs by host, so a rule that only oxlint implements is
  not enforced everywhere. The shared rule set in
  `@craft/eslint-config` is kept deliberately close to the oxlint rules for
  this reason.
- TypeScript 7 and TypeScript 6 coexist in the repository. The split is
  explicit and documented, but it is a temporary state until typescript-eslint
  supports the TypeScript 7 API.

### Neutral

- The repository is not a git repository yet; the foundation assumes it will
  live in one, and the CI workflows are written against that assumption.
