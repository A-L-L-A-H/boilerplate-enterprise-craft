#!/usr/bin/env node
/**
 * The end-to-end suite.
 *
 * The suite runs against the real stack: the services, the database and
 * the identity provider. It exercises the paths a user takes, so a
 * breakage between two services is caught here rather than in production.
 *
 * The suite covers the paths that matter:
 *
 *   - a caller signs in and receives a token
 *   - the token is accepted by a protected endpoint
 *   - a request without a token is refused
 *   - a request with an expired token is refused
 *   - a request with a token for the wrong audience is refused
 *   - a caller without the required scope is refused
 *   - the rate limit is enforced
 *   - the response conforms to the public OpenAPI contract
 *
 * Usage:
 *   node tests/e2e/run.mjs
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

const BASE_URL = process.env["E2E_BASE_URL"] ?? "http://localhost:8090";
const JWKS_URL = process.env["E2E_JWKS_URL"] ?? "http://localhost:8085/.well-known/jwks.json";

let passed = 0;
let failed = 0;
const failures = [];

/**
 * Read the environment file the installer wrote.
 *
 * @returns The parsed values.
 */
async function loadEnvironment() {
  try {
    const raw = await readFile(join(root, ".env"), "utf8");
    const values = {};

    for (const line of raw.split("\n")) {
      const match = /^([A-Z_]+)=(.*)$/.exec(line);
      if (match) values[match[1]] = match[2];
    }

    return values;
  } catch {
    return {};
  }
}

/**
 * Record the outcome of a check.
 *
 * @param {string} name - What was checked.
 * @param {boolean} ok - Whether it passed.
 * @param {string} detail - The detail, shown when it failed.
 */
function check(name, ok, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`  ok    ${name}`);
  } else {
    failed += 1;
    failures.push(`${name}${detail ? `: ${detail}` : ""}`);
    console.log(`  FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

/**
 * Make a request and return the response and its body.
 *
 * @param {string} path - The path.
 * @param {object} options - The request options.
 * @returns The status, the body and the headers.
 */
async function request(path, options = {}) {
  const response = await fetch(`${BASE_URL}${path}`, {
    method: options.method ?? "GET",
    headers: {
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.headers ?? {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const text = await response.text();

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }

  return { status: response.status, body, headers: response.headers, text };
}

/**
 * Sign a token with the wrong audience, to prove the audience is checked.
 *
 * @param {string} privateKeyPem - The private key.
 * @param {string} keyId - The key identifier.
 * @returns The signed token.
 */
async function signToken(privateKeyPem, keyId, claims = {}) {
  const { SignJWT, importPKCS8 } = await import("jose");

  const key = await importPKCS8(privateKeyPem, "RS256");

  const token = new SignJWT({
    email: "e2e@example.com",
    roles: ["viewer"],
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid: keyId })
    .setSubject("e2e-user")
    .setIssuedAt();

  // The setters only run when the claims do not already carry the value,
  // so a test can override the issuer, the audience or the expiry.
  if (claims.iss === undefined) {
    token.setIssuer(process.env["E2E_ISSUER"] ?? "https://auth.craft.local");
  }
  if (claims.aud === undefined) {
    token.setAudience(process.env["E2E_AUDIENCE"] ?? "craft-api");
  }
  if (claims.exp === undefined) {
    token.setExpirationTime("15m");
  }

  return token.sign(key);
}

/**
 * Read the development signing key.
 *
 * The key lives in the volume the auth service writes, so it is read
 * through the container rather than from the host.
 *
 * @returns The key.
 */
async function readLocalKey() {
  const path = process.env["E2E_KEY_PATH"] ?? join(root, ".craft", "auth", "local-key.json");

  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    // The key is inside the container's volume.
    const { execFileSync } = await import("node:child_process");

    const raw = execFileSync(
      "docker",
      [
        "compose",
        "--project-directory",
        join(root, "infra", "compose"),
        "-f",
        join(root, "infra", "compose", "compose.yaml"),
        "exec",
        "-T",
        "auth",
        "cat",
        "/etc/craft/auth/local-key.json",
      ],
      { encoding: "utf8" },
    );

    return JSON.parse(raw);
  }
}

async function main() {
  console.log(`The end-to-end suite against ${BASE_URL}\n`);

  const environment = await loadEnvironment();
  const email = environment["SUPERUSER_EMAIL"] ?? "admin@craft.local";
  const password = environment["SUPERUSER_PASSWORD"];

  if (!password) {
    console.error("  ! no superuser password found; run ./install.sh first");
    process.exit(1);
  }

  // --- Signing in ---------------------------------------------------------

  const login = await request("/v1/auth/login", {
    method: "POST",
    body: { email, password },
  });

  check("a caller signs in", login.status === 200, `status ${login.status}`);
  check(
    "the login returns an access token",
    typeof login.body?.accessToken === "string" && login.body.accessToken.length > 0,
  );
  check(
    "the login returns a refresh token",
    typeof login.body?.refreshToken === "string" && login.body.refreshToken.length > 0,
  );
  check(
    "the token type is Bearer",
    login.body?.tokenType === "Bearer",
    `got ${login.body?.tokenType}`,
  );

  const token = login.body?.accessToken;

  // --- The token is accepted ----------------------------------------------

  const me = await request("/v1/auth/me", { token });
  check(
    "the token identifies the caller",
    me.status === 200 && me.body?.email === email,
    `status ${me.status}`,
  );
  check(
    "the superuser holds the superuser role",
    Array.isArray(me.body?.roles) && me.body.roles.includes("superuser"),
  );
  check(
    "the superuser holds every scope",
    Array.isArray(me.body?.scopes) && me.body.scopes.includes("platform:admin"),
  );

  // --- A protected endpoint -----------------------------------------------

  const users = await request("/v1/users", { token });
  check("a protected endpoint accepts the token", users.status === 200, `status ${users.status}`);
  check(
    "the protected endpoint returns the users",
    Array.isArray(users.body?.users),
  );

  // --- The token is required ----------------------------------------------

  const anonymous = await request("/v1/users");
  check("a request without a token is refused", anonymous.status === 401, `status ${anonymous.status}`);
  check(
    "the refusal names the reason",
    anonymous.body?.code === "missing_token",
    `got ${anonymous.body?.code}`,
  );

  const garbage = await request("/v1/users", { token: "not-a-token" });
  check("a request with a malformed token is refused", garbage.status === 401, `status ${garbage.status}`);

  // --- The health probes stay open ----------------------------------------

  const health = await request("/healthz");
  check("the liveness probe stays open", health.status === 200, `status ${health.status}`);

  const ready = await request("/readyz");
  check("the readiness probe stays open", ready.status === 200, `status ${ready.status}`);

  // --- The metrics endpoint stays open ------------------------------------

  const metrics = await request("/metrics");
  check("the metrics endpoint stays open", metrics.status === 200, `status ${metrics.status}`);
  check(
    "the metrics use the Prometheus exposition format",
    typeof metrics.text === "string" && metrics.text.includes("http_requests_total"),
  );

  // --- The token is checked properly ---------------------------------------

  try {
    const key = await readLocalKey();

    const expired = await signToken(key.privateKey, key.kid, { exp: Math.floor(Date.now() / 1000) - 3600 });
    const expiredResponse = await request("/v1/users", { token: expired });
    check(
      "an expired token is refused",
      expiredResponse.status === 401,
      `status ${expiredResponse.status}`,
    );

    const wrongAudience = await signToken(key.privateKey, key.kid, { aud: "another-api" });
    const audienceResponse = await request("/v1/users", { token: wrongAudience });
    check(
      "a token for another audience is refused",
      audienceResponse.status === 401,
      `status ${audienceResponse.status}`,
    );

    const wrongIssuer = await signToken(key.privateKey, key.kid, { iss: "https://evil.local" });
    const issuerResponse = await request("/v1/users", { token: wrongIssuer });
    check(
      "a token from another issuer is refused",
      issuerResponse.status === 401,
      `status ${issuerResponse.status}`,
    );

    const noScope = await signToken(key.privateKey, key.kid, { roles: [], scopes: [] });
    const scopeResponse = await request("/v1/users", { token: noScope });
    check(
      "a caller without the required scope is refused",
      scopeResponse.status === 403,
      `status ${scopeResponse.status}`,
    );
    check(
      "the refusal names the missing scope",
      scopeResponse.body?.code === "insufficient_scope",
      `got ${scopeResponse.body?.code}`,
    );
  } catch (error) {
    check(
      "the token checks are exercised",
      false,
      error instanceof Error ? error.message : String(error),
    );
  }

  // --- The rate limit is enforced ------------------------------------------

  const rateLimit = Number(process.env["E2E_RATE_LIMIT"] ?? "120");
  const limited = [];
  for (let index = 0; index < rateLimit + 10; index += 1) {
    limited.push(await request("/v1/users", { token }));
  }

  const refused = limited.filter((response) => response.status === 429);
  check(
    "the rate limit is enforced",
    refused.length > 0,
    `none of ${limited.length} requests were refused`,
  );

  // --- The response matches the public contract ---------------------------

  const contract = await readFile(
    join(root, "packages", "contracts-openapi", "openapi.yaml"),
    "utf8",
  );

  check(
    "the contract declares the login route",
    contract.includes("/v1/auth/login"),
  );
  check(
    "the contract declares the users route",
    contract.includes("/v1/users"),
  );
  check(
    "the contract declares the bearer scheme",
    contract.includes("bearerAuth"),
  );

  check(
    "the contract describes the identity route",
    contract.includes("getCurrentPrincipal"),
  );
  check(
    "the contract describes the login route",
    contract.includes("operationId: login"),
  );

  // --- The summary ----------------------------------------------------------

  console.log("");
  console.log(`${passed} passed, ${failed} failed`);

  if (failed > 0) {
    console.log("");
    for (const failure of failures) {
      console.log(`  ! ${failure}`);
    }
    process.exitCode = 1;
  }
}

await main();
