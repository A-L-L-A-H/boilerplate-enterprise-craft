# Authentication

The platform authenticates every request with a stateless bearer token.
The token is a JWT signed by the identity provider, so each service
verifies it on its own against the provider's JWKS endpoint. No service
holds a signing key, and no service shares a session.

## The contract

`packages/auth-core/` holds the contract every runtime implements:

| File            | What it holds                                             |
| --------------- | --------------------------------------------------------- |
| `roles.json`    | The roles, the scopes they grant, and the scope each route needs |
| `src/types.ts`  | The claims, the principal and the configuration            |
| `src/rbac.ts`   | The scope expansion and the route lookup                  |
| `src/rate-limit.ts` | The token bucket                                      |

The four runtimes implement the same rules:

| Runtime   | Implementation      | Library                          |
| --------- | ------------------- | -------------------------------- |
| TypeScript | `packages/module-sdk`, `apps/api-ts/src/auth` | `jose` 6.3.1, `@node-rs/argon2` 2.2.2 |
| Go        | `apps/api-go/internal/auth` | `lestrrat-go/jwx` v3.5.1 |
| Python    | `apps/worker-py/src/craft_worker/auth` | `PyJWT` 2.15.1, `cryptography` 51.0.1 |
| Rust      | `apps/lib-rs/src/auth` | `jsonwebtoken` 12.0.0 |

Every runtime reports the same failure reasons, so a caller sees the same
answer whichever service answers:

`missing_token`, `invalid_token`, `expired_token`, `not_yet_valid`,
`wrong_issuer`, `wrong_audience`, `insufficient_scope`, `inactive_user`.

The rate limit is reported separately as `rate_limited`, because the caller
acts on it by waiting rather than by asking for a wider scope.

## Signing in

```bash
curl -sS -X POST http://localhost:8090/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"admin@craft.local","password":"<the password>"}'
```

The response carries an access token and a refresh token.

The access token is a JWT with the service's claims:

```json
{
  "sub": "the user id",
  "email": "the user email",
  "roles": ["superuser"],
  "iss": "https://auth.craft.local",
  "aud": "craft-api",
  "iat": 1797100000,
  "exp": 1797100900
}
```

The refresh token is opaque. It is stored hashed, so a database leak does
not expose a usable credential, and it is revoked when it is exchanged, so
a leaked refresh token is usable once.

## The scopes

A scope names one permission. A role grants a set of them.

| Role         | Grants                                              |
| ------------ | --------------------------------------------------- |
| `superuser`  | Every scope, including the ones added later         |
| `admin`      | The users, the platform configuration and the audit trail |
| `operator`   | The day-to-day operations                           |
| `auditor`    | Reading the audit trail and the platform state      |
| `viewer`     | Reading the platform state                         |
| `service`    | A machine-to-machine caller                         |

The scope a route needs comes from the shared catalogue, so the contract
is the same in every runtime. A route that is not in the catalogue needs no
scope.

## The guards

Every route except the probes requires a token:

- `/healthz`, `/readyz` and `/metrics` are open, because a probe and a
  scraper have no principal.
- Every other route needs a valid token and the scopes the catalogue
  names.

The rate limit is applied per principal, so one caller cannot exhaust the
capacity the others have.

## The development identity provider

The local stack has no real identity provider, so `apps/auth-dev` plays
one. It publishes a key at the well-known JWKS path and signs the tokens
the platform issues.

The key is written to a volume that every service mounts, so they all
trust the same key. The installer writes it on the first run.

In production, the identity provider holds the private key and publishes
the public half. The services only ever see the public key.

## The first administrator

The installer creates the superuser on the first run and prints the
credentials. The account is idempotent: a later run leaves the rest of the
account alone and only brings the password in step with the environment
file, so restarting never locks you out.

```bash
./install.sh --superuser-email me@example.com --superuser-password 'a long password'
```

## The passwords

A password is stored as an Argon2id hash. The plain password never
reaches the database, and it never leaves the request that carries it.

## The tests

```bash
make test          # the authentication suites of all four runtimes
make e2e           # the flows against the running stack
```

The end-to-end suite covers signing in, the token being accepted, the
token being refused when it is expired, when it is for another audience,
when it is from another issuer, when the caller holds no scope, and when
the rate limit is exhausted.
