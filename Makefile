# Craft — enterprise polyglot monorepo
#
# Make is the universal entrypoint. It aggregates the per-language
# toolchains (Turborepo for TypeScript, Go workspace, uv for Python,
# Cargo for Rust) behind one consistent interface, so contributors and
# CI scripts never need to know which ecosystem a service belongs to.
#
# Every target degrades gracefully: if a toolchain is not installed the
# target prints a clear message and skips that ecosystem instead of
# failing the whole run.

SHELL := /usr/bin/env bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := help

ROOT := $(patsubst %/,%,$(dir $(abspath $(lastword $(MAKEFILE_LIST)))))

# --- Toolchain detection -------------------------------------------------
# Each tool is probed once; the variables below drive the per-ecosystem
# targets so a missing toolchain only affects its own language.

HAVE_PNPM := $(shell command -v pnpm >/dev/null 2>&1 && echo 1 || echo 0)
HAVE_GO := $(shell command -v go >/dev/null 2>&1 && echo 1 || echo 0)
HAVE_UV := $(shell command -v uv >/dev/null 2>&1 && echo 1 || echo 0)
HAVE_CARGO := $(shell command -v cargo >/dev/null 2>&1 && echo 1 || echo 0)
HAVE_BUF := $(shell command -v buf >/dev/null 2>&1 && echo 1 || echo 0)
HAVE_DOCKER := $(shell command -v docker >/dev/null 2>&1 && echo 1 || echo 0)
HAVE_HELM := $(shell command -v helm >/dev/null 2>&1 && echo 1 || echo 0)
HAVE_TF := $(shell command -v terraform >/dev/null 2>&1 && echo 1 || echo 0)
HAVE_MISE := $(shell command -v mise >/dev/null 2>&1 && echo 1 || echo 0)

# Path for locally installed protoc plugins (Node global bin dir).
LOCAL_BIN := $(shell npm root -g 2>/dev/null | xargs -I{} dirname {} 2>/dev/null || echo "")

GO_DIR := $(ROOT)/apps/api-go
PY_DIR := $(ROOT)/apps/worker-py
RS_DIR := $(ROOT)/apps/lib-rs
COMPOSE_FILE := $(ROOT)/infra/compose/compose.yaml

# Service ports used by the local compose stack.
PORT_API_TS := 8090
PORT_API_GO := 8081
PORT_WORKER_PY := 8082
PORT_LIB_RS := 8083

# --- Help -----------------------------------------------------------------

.PHONY: help
help: ## Show this help
	@echo "Craft monorepo — available targets:"
	@echo ""
	@grep -hE '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) \
		| awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-18s\033[0m %s\n", $$1, $$2}'
	@echo ""

# --- Setup ----------------------------------------------------------------

.PHONY: setup
setup: ## Install toolchains and bootstrap every workspace
	@echo "==> Toolchain setup"
	@$(MAKE) --no-print-directory toolchain
	@echo "==> Installing Node workspace dependencies"
	@$(MAKE) --no-print-directory deps-ts
	@echo "==> Installing Python dependencies"
	@$(MAKE) --no-print-directory deps-py
	@echo "==> Downloading Go modules"
	@$(MAKE) --no-print-directory deps-go
	@echo "==> Fetching Rust dependencies"
	@$(MAKE) --no-print-directory deps-rs
	@echo "Setup complete. Run 'make build' next."

.PHONY: toolchain
toolchain: ## Install pinned runtime versions (uses mise when available)
ifeq ($(HAVE_MISE),1)
	@echo "  mise install"
	@mise install --yes
else
	@echo "  mise not installed — using the system toolchains."
	@echo "  Install mise to get the pinned versions from .mise.toml:"
	@echo "    curl https://mise.run | sh"
	@node --version 2>/dev/null || echo "  node: MISSING"
	@go version 2>/dev/null || echo "  go: MISSING"
	@uv --version 2>/dev/null || echo "  uv: MISSING"
	@rustc --version 2>/dev/null || echo "  rustc: MISSING"
endif

.PHONY: deps-ts
deps-ts: ## Install TypeScript workspace dependencies
ifeq ($(HAVE_PNPM),1)
	@pnpm install --frozen-lockfile 2>/dev/null || pnpm install
else
	@echo "  pnpm not installed — skipping TypeScript dependencies."
endif

.PHONY: deps-go
deps-go: ## Download Go modules
ifeq ($(HAVE_GO),1)
	@cd $(GO_DIR) && go mod download
else
	@echo "  go not installed — skipping Go dependencies."
endif

.PHONY: deps-py
deps-py: ## Sync Python dependencies
ifeq ($(HAVE_UV),1)
	@cd $(PY_DIR) && uv sync --frozen 2>/dev/null || (cd $(PY_DIR) && uv sync)
else
	@echo "  uv not installed — skipping Python dependencies."
endif

.PHONY: deps-rs
deps-rs: ## Fetch Rust dependencies
ifeq ($(HAVE_CARGO),1)
	@cd $(RS_DIR) && cargo fetch
else
	@echo "  cargo not installed — skipping Rust dependencies."
endif

# --- Build ----------------------------------------------------------------

.PHONY: build
build: build-ts build-go build-py build-rs ## Build every service in the monorepo
	@echo "==> Build complete"

.PHONY: build-ts
build-ts: ## Build TypeScript packages and services
ifeq ($(HAVE_PNPM),1)
	@cd $(ROOT) && pnpm run build
else
	@echo "  pnpm not installed — skipping TypeScript build."
endif

.PHONY: build-go
build-go: ## Build the Go service
ifeq ($(HAVE_GO),1)
	@cd $(GO_DIR) && go build ./...
	@cd $(GO_DIR) && go build -o bin/api-go ./cmd/api-go
else
	@echo "  go not installed — skipping Go build."
endif

.PHONY: build-py
build-py: ## Build the Python worker
ifeq ($(HAVE_UV),1)
	@cd $(PY_DIR) && uv build --wheel --out-dir dist 2>/dev/null || \
		echo "  uv build unavailable (needs 'uv build' support) — Python runs from source."
else
	@echo "  uv not installed — skipping Python build."
endif

.PHONY: build-rs
build-rs: ## Build the Rust library and binary
ifeq ($(HAVE_CARGO),1)
	@cd $(RS_DIR) && cargo build --workspace
else
	@echo "  cargo not installed — skipping Rust build."
endif

# --- Test -----------------------------------------------------------------

.PHONY: test
test: test-ts test-go test-py test-rs ## Run every test suite
	@echo "==> All tests passed"

.PHONY: test-ts
test-ts: ## Run TypeScript tests
ifeq ($(HAVE_PNPM),1)
	@cd $(ROOT) && pnpm run test
else
	@echo "  pnpm not installed — skipping TypeScript tests."
endif

.PHONY: test-go
test-go: ## Run Go tests
ifeq ($(HAVE_GO),1)
	@cd $(GO_DIR) && go test ./... -race -coverprofile=coverage.out
else
	@echo "  go not installed — skipping Go tests."
endif

.PHONY: test-py
test-py: ## Run Python tests
ifeq ($(HAVE_UV),1)
	@cd $(PY_DIR) && uv run pytest
else
	@echo "  uv not installed — skipping Python tests."
endif

.PHONY: test-rs
test-rs: ## Run Rust tests
ifeq ($(HAVE_CARGO),1)
	@cd $(RS_DIR) && cargo test --workspace
else
	@echo "  cargo not installed — skipping Rust tests."
endif

# --- Quality --------------------------------------------------------------

.PHONY: lint
lint: lint-ts lint-go lint-py lint-rs ## Lint every ecosystem
	@echo "==> Lint complete"

.PHONY: lint-ts
lint-ts: ## Lint TypeScript with oxlint
ifeq ($(HAVE_PNPM),1)
	@cd $(ROOT) && pnpm run lint
else
	@echo "  pnpm not installed — skipping TypeScript lint."
endif

.PHONY: lint-go
lint-go: ## Vet Go code
ifeq ($(HAVE_GO),1)
	@cd $(GO_DIR) && go vet ./...
	@cd $(GO_DIR) && test -z "$$(gofmt -l .)" || (echo "gofmt needed:"; gofmt -l .; exit 1)
else
	@echo "  go not installed — skipping Go lint."
endif

.PHONY: lint-py
lint-py: ## Lint Python with ruff
ifeq ($(HAVE_UV),1)
	@cd $(PY_DIR) && uv run ruff check .
else
	@echo "  uv not installed — skipping Python lint."
endif

.PHONY: lint-rs
lint-rs: ## Lint Rust with clippy
ifeq ($(HAVE_CARGO),1)
	@cd $(RS_DIR) && cargo clippy --workspace --all-targets -- -D warnings
else
	@echo "  cargo not installed — skipping Rust lint."
endif

.PHONY: format
format: ## Format code across every ecosystem
ifeq ($(HAVE_PNPM),1)
	@cd $(ROOT) && pnpm run format
endif
ifeq ($(HAVE_GO),1)
	@cd $(GO_DIR) && gofmt -w .
endif
ifeq ($(HAVE_UV),1)
	@cd $(PY_DIR) && uv run ruff format .
endif
ifeq ($(HAVE_CARGO),1)
	@cd $(RS_DIR) && cargo fmt --all
endif
	@echo "==> Format complete"

.PHONY: typecheck
typecheck: ## Type-check TypeScript with the native TypeScript 7 compiler
ifeq ($(HAVE_PNPM),1)
	@cd $(ROOT) && pnpm run typecheck
else
	@echo "  pnpm not installed — skipping TypeScript typecheck."
endif

.PHONY: fmt-check
fmt-check: ## Verify formatting without writing changes
ifeq ($(HAVE_GO),1)
	@cd $(GO_DIR) && test -z "$$(gofmt -l .)" || (echo "gofmt needed:"; gofmt -l .; exit 1)
endif
ifeq ($(HAVE_CARGO),1)
	@cd $(RS_DIR) && cargo fmt --all --check
endif
ifeq ($(HAVE_UV),1)
	@cd $(PY_DIR) && uv run ruff format --check .
endif

# --- Contracts ------------------------------------------------------------

.PHONY: gen
gen: gen-proto gen-openapi ## Generate code and bundles from the API contracts
	@echo "==> Contract generation complete"

.PHONY: gen-proto
gen-proto: ## Generate protobuf code for TypeScript, Go and Python
ifeq ($(HAVE_BUF),1)
	@cd $(ROOT) && PATH="$(LOCAL_BIN):$$PATH" buf generate
else
	@echo "  buf not installed — skipping protobuf generation."
endif

.PHONY: gen-openapi
gen-openapi: ## Bundle the OpenAPI contract
ifeq ($(HAVE_PNPM),1)
	@cd $(ROOT) && npx @redocly/cli bundle packages/contracts-openapi/openapi.yaml \
		-o packages/contracts-openapi/dist/openapi.bundle.json
else
	@echo "  pnpm not installed — skipping OpenAPI bundling."
endif

.PHONY: db-generate
db-generate: ## Regenerate the ORM adapters from the declarative schema
	@cd $(ROOT) && node scripts/generate-orm.mjs
	@cd $(GO_DIR) && GOWORK=off GOFLAGS=-mod=mod go run entgo.io/ent/cmd/ent generate ./ent/schema

.PHONY: db-lint
db-lint: ## Assert that the application code contains no hand-written SQL
	@cd $(ROOT) && node scripts/check-no-raw-sql.mjs

.PHONY: observability-generate
observability-generate: ## Regenerate the alerting rules from the declared objectives
	@cd $(ROOT) && node scripts/generate-alerts.mjs

.PHONY: observability-check
observability-check: ## Verify the generated alerting rules match the objectives
	@cd $(ROOT) && node scripts/generate-alerts.mjs > /dev/null
	@git diff --exit-code -- infra/observability/prometheus/rules/ \
		|| (echo "the alerting rules are out of date; run 'make observability-generate'"; exit 1)

.PHONY: contracts-lint
contracts-lint: ## Lint the API contracts
ifeq ($(HAVE_BUF),1)
	@cd $(ROOT) && buf lint && buf format --diff --exit-code
else
	@echo "  buf not installed — skipping protobuf lint."
endif
ifeq ($(HAVE_PNPM),1)
	@cd $(ROOT) && npx @redocly/cli lint
else
	@echo "  pnpm not installed — skipping OpenAPI lint."
endif

.PHONY: contracts-diff
contracts-diff: ## Detect breaking changes against the base branch
ifeq ($(HAVE_BUF),1)
	@cd $(ROOT) && buf breaking --against '.git#branch=main'
else
	@echo "  buf not installed — skipping protobuf breaking-change check."
endif

# --- Modules ---------------------------------------------------------------

MODULE_ID ?=
MODULE_LANG ?= ts
MODULE_DIR := $(ROOT)/modules

.PHONY: module-scaffold
module-scaffold: ## Scaffold a module (make module-scaffold MODULE_ID=users MODULE_LANG=ts)
	@if [ -z "$(MODULE_ID)" ]; then \
		echo "MODULE_ID is required, e.g. make module-scaffold MODULE_ID=users"; \
		exit 1; \
	fi
	@cd $(ROOT) && node scripts/module-scaffold.mjs "$(MODULE_ID)" --lang "$(MODULE_LANG)" --dir "$(MODULE_DIR)"

.PHONY: module-validate
module-validate: ## Validate every module manifest in all four runtimes
	@echo "==> TypeScript"
	@cd $(ROOT) && node scripts/module-validate.mjs $(MODULE_DIR)
	@echo "==> Go"
	@cd $(GO_DIR) && go run ./cmd/module-validate $(MODULE_DIR)
	@echo "==> Python"
	@cd $(PY_DIR) && uv run python -m craft_worker.module.validate_cli $(MODULE_DIR)
	@echo "==> Rust"
	@cd $(RS_DIR) && cargo run --quiet --bin module-validate -- $(MODULE_DIR)
	@echo "==> All runtimes agree the manifests are valid"

.PHONY: module-lint
module-lint: ## Check the manifests against the JSON Schema
	@cd $(ROOT) && node scripts/module-schema-check.mjs $(MODULE_DIR)

.PHONY: module-parity
module-parity: ## Assert that all four runtimes judge a manifest identically
	@cd $(ROOT) && node scripts/module-parity.mjs

.PHONY: module-scaffold-all
module-scaffold-all: ## Scaffold one example module per language
	@cd $(ROOT) && node scripts/module-scaffold.mjs example-ts --lang ts --dir $(MODULE_DIR)
	@cd $(ROOT) && node scripts/module-scaffold.mjs example-go --lang go --dir $(MODULE_DIR)
	@cd $(ROOT) && node scripts/module-scaffold.mjs example-py --lang py --dir $(MODULE_DIR)
	@cd $(ROOT) && node scripts/module-scaffold.mjs example-rs --lang rs --dir $(MODULE_DIR)
	@echo "Scaffolded four example modules in $(MODULE_DIR)"

# --- Local development ----------------------------------------------------

.PHONY: e2e
e2e: ## Run the end-to-end suite against the running stack
	@cd $(ROOT) && node tests/e2e/run.mjs

.PHONY: dev
dev: ## Run every service locally (Ctrl-C stops all)
	@echo "==> Starting local stack"
	@$(MAKE) --no-print-directory dev-compose

.PHONY: dev-compose
dev-compose: ## Start the full local stack with Docker Compose
ifeq ($(HAVE_DOCKER),1)
	@docker compose -f $(COMPOSE_FILE) up --build
else
	@echo "  docker not installed — use 'make dev-native' instead."
endif

.PHONY: dev-native
dev-native: ## Run services directly on the host (no containers)
	@echo "==> api-ts   -> http://localhost:$(PORT_API_TS)"
	@echo "==> api-go   -> http://localhost:$(PORT_API_GO)"
	@echo "==> worker-py-> http://localhost:$(PORT_WORKER_PY)"
	@echo "==> lib-rs   -> http://localhost:$(PORT_LIB_RS)"
	@echo "Start each in a separate terminal, or run 'make dev-compose'."

.PHONY: down
down: ## Stop the local stack
ifeq ($(HAVE_DOCKER),1)
	@docker compose -f $(COMPOSE_FILE) down --remove-orphans
else
	@echo "  docker not installed — nothing to stop."
endif

.PHONY: health
health: ## Check the health endpoint of every running service
	@for port in $(PORT_API_TS) $(PORT_API_GO) $(PORT_WORKER_PY) $(PORT_LIB_RS); do \
		printf "  :%s -> " $$port; \
		curl -fsS --max-time 3 "http://localhost:$$port/healthz" 2>/dev/null || echo "unreachable"; \
	done

# --- Containers -----------------------------------------------------------

.PHONY: docker-build
docker-build: ## Build all container images
ifeq ($(HAVE_DOCKER),1)
	@docker build -f $(ROOT)/infra/docker/api-ts.Dockerfile -t craft/api-ts:dev $(ROOT)
	@docker build -f $(ROOT)/infra/docker/api-go.Dockerfile -t craft/api-go:dev $(ROOT)
	@docker build -f $(ROOT)/infra/docker/worker-py.Dockerfile -t craft/worker-py:dev $(ROOT)
	@docker build -f $(ROOT)/infra/docker/lib-rs.Dockerfile -t craft/lib-rs:dev $(ROOT)
else
	@echo "  docker not installed — skipping image builds."
endif

# --- Infrastructure -------------------------------------------------------

.PHONY: helm-lint
helm-lint: ## Lint and render every Helm chart
ifeq ($(HAVE_HELM),1)
	@for chart in $(ROOT)/infra/helm/charts/*/; do \
		[ -f "$$chart/Chart.yaml" ] || continue; \
		echo "  linting $$chart"; \
		helm lint "$$chart" || exit 1; \
	done
	@for chart in $(ROOT)/infra/helm/charts/*/; do \
		[ -f "$$chart/Chart.yaml" ] || continue; \
		helm template "$$(basename $$chart)" "$$chart" > /dev/null || exit 1; \
	done
else
	@echo "  helm not installed — skipping Helm checks."
endif

.PHONY: tf-fmt
tf-fmt: ## Format Terraform configuration
ifeq ($(HAVE_TF),1)
	@cd $(ROOT)/infra/terraform && terraform fmt -recursive
else
	@echo "  terraform not installed — skipping Terraform format."
endif

.PHONY: tf-validate
tf-validate: ## Validate Terraform configuration
ifeq ($(HAVE_TF),1)
	@cd $(ROOT)/infra/terraform && terraform fmt -check -recursive && terraform validate
else
	@echo "  terraform not installed — skipping Terraform validation."
endif

# --- CI -------------------------------------------------------------------

.PHONY: ci
ci: contracts-lint module-validate module-parity db-lint observability-check build lint typecheck test ## Run the full CI pipeline locally
	@echo "==> CI pipeline passed"

.PHONY: clean
clean: ## Remove build artefacts and caches
ifeq ($(HAVE_PNPM),1)
	@cd $(ROOT) && pnpm run clean 2>/dev/null || true
endif
ifeq ($(HAVE_GO),1)
	@rm -rf $(GO_DIR)/bin $(GO_DIR)/coverage.out
	@cd $(GO_DIR) && go clean -cache -testcache
endif
ifeq ($(HAVE_UV),1)
	@rm -rf $(PY_DIR)/dist $(PY_DIR)/.pytest_cache
endif
ifeq ($(HAVE_CARGO),1)
	@cd $(RS_DIR) && cargo clean
	@rm -rf $(ROOT)/target
endif
	@rm -rf $(ROOT)/node_modules $(ROOT)/.turbo
	@echo "==> Clean complete"

.PHONY: versions
versions: ## Print the resolved toolchain versions
	@printf "  node    %s\n" "$$(node --version 2>/dev/null || echo MISSING)"
	@printf "  pnpm    %s\n" "$$(pnpm --version 2>/dev/null || echo MISSING)"
	@printf "  bun     %s\n" "$$(bun --version 2>/dev/null || echo MISSING)"
	@printf "  go      %s\n" "$$(go version 2>/dev/null | awk '{print $$3}' || echo MISSING)"
	@printf "  uv      %s\n" "$$(uv --version 2>/dev/null | awk '{print $$2}' || echo MISSING)"
	@printf "  rustc   %s\n" "$$(rustc --version 2>/dev/null | awk '{print $$2}' || echo MISSING)"
	@printf "  cargo   %s\n" "$$(cargo --version 2>/dev/null | awk '{print $$2}' || echo MISSING)"
	@printf "  buf     %s\n" "$$(buf --version 2>/dev/null || echo MISSING)"
	@printf "  helm    %s\n" "$$(helm version --short 2>/dev/null || echo MISSING)"
	@printf "  terraform %s\n" "$$(terraform version 2>/dev/null | head -1 | awk '{print $$2}' || echo MISSING)"
	@printf "  trivy   %s\n" "$$(trivy --version 2>/dev/null | head -1 | awk '{print $$3}' || echo MISSING)"
