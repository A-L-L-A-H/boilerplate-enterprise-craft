# Getting started

The Craft platform runs on a machine with Docker and the language
toolchains. The installer brings the whole stack up and creates the first
administrator.

## Requirements

| Tool   | Version | Check                        |
| ------ | ------- | ---------------------------- |
| Node   | 26.15.0 | `node --version`             |
| pnpm   | 12.29.0 | `pnpm --version`             |
| Go     | 1.27.5  | `go version`                 |
| Python | 3.15    | `uv run python --version`    |
| Rust   | 1.100.1 | `cargo --version`            |
| Docker | any     | `docker compose version`     |

The pinned versions live in `.mise.toml`. If `mise` is installed, the
installer uses it to fetch them:

```bash
mise install
```

Without `mise`, install the toolchains above by hand.

## Install

```bash
./install.sh
```

The installer:

1. checks that every tool is present
2. writes `.env` with the local configuration
3. installs the dependencies of all four ecosystems
4. builds the container images
5. starts the stack and waits for it to become ready
6. creates the superuser and prints the credentials

It is safe to run more than once. The superuser is only created on the
first run, and its password is kept in step with `.env`, so restarting
never locks you out.

### Options

```bash
./install.sh --no-start                      # install only
./install.sh --reset                          # drop the database and start over
./install.sh --superuser-email me@example.com
./install.sh --superuser-password 'a long password'
```

## The stack

| Service     | Address                        | Purpose                     |
| ----------- | ------------------------------ | --------------------------- |
| `api-ts`    | http://localhost:8090          | The TypeScript API          |
| `api-go`    | http://localhost:8081          | The Go API                  |
| `worker-py` | http://localhost:8082          | The Python worker           |
| `lib-rs`    | http://localhost:8083          | The Rust service            |
| `auth`      | http://localhost:8085          | The development identity provider |
| PostgreSQL  | localhost:5432                | The database                |
| Redis       | localhost:6379                | The cache                   |
| Prometheus  | http://localhost:9090          | The metrics and the alerts  |
| Grafana     | http://localhost:3000          | The dashboards              |
| Jaeger      | http://localhost:16686         | The traces                  |

The host's Traefik serves the services on port 80, so `api-ts.localhost`
and the other host names resolve there too.

## Signing in

```bash
curl -sS -X POST http://localhost:8090/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"admin@craft.local","password":"<the password>"}'
```

The response carries an access token and a refresh token. The access token
is a JWT, so it is verified by any service against the identity
provider's JWKS endpoint:

```bash
curl -sS http://localhost:8090/v1/users \
  -H "authorization: Bearer <the access token>"
```

The endpoints under `/healthz`, `/readyz` and `/metrics` are open: a probe
and a scraper have no principal.

## Without the installer

The stack can also be started directly:

```bash
make setup     # install the dependencies
make build     # build every service
make dev       # start the stack
make health    # check every service
make down      # stop the stack
```

The environment file is written by hand in that case:

```bash
cp .env.example .env
```

## The commands

| Command             | What it does                                    |
| ------------------- | ----------------------------------------------- |
| `make setup`        | Install the toolchains and the dependencies      |
| `make build`        | Build every service                             |
| `make test`         | Run every test suite                            |
| `make lint`         | Lint every ecosystem                             |
| `make typecheck`    | Type-check the TypeScript workspaces             |
| `make ci`           | The whole pipeline, as the CI runs it            |
| `make db-generate`  | Regenerate the ORM adapters from the schema       |
| `make module-validate` | Validate the module manifests in every runtime |
| `make module-parity`   | Assert the runtimes agree on a manifest      |
| `make observability-generate` | Regenerate the alerting rules         |
| `make e2e`          | Run the end-to-end suite against the stack      |

## The tests

The unit tests run without a database:

```bash
make test
```

The database tests and the end-to-end suite need the stack running:

```bash
make dev
make e2e
```
