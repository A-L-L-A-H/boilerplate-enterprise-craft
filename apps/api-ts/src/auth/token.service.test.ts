import { describe, expect, it } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";

import { TokenVerifier, classify } from "./token.service.js";
import type { AuthConfig } from "@craft/auth-core";

/**
 * The key pair the tests sign with.
 *
 * It is generated once, so the tests need no identity provider.
 */
const keys = await generateKeyPair("RS256", { extractable: true });
const privateKey = keys.privateKey;
const publicJwk = { ...(await exportJWK(keys.publicKey)), kid: "test-key", alg: "RS256", use: "sig" };

/** The configuration the verifier uses. */
const config: AuthConfig = {
  issuer: "https://auth.test.local",
  audience: "craft-api",
  jwksUri: "http://127.0.0.1:1/.well-known/jwks.json",
  accessTokenTtlSeconds: 900,
  refreshTokenTtlSeconds: 2592000,
  rateLimitPerMinute: 120,
  clockSkewSeconds: 0,
};

/**
 * Sign a token for the tests.
 *
 * @param claims - The claims to include.
 * @param options - The signing options.
 * @returns The signed token.
 */
async function sign(
  claims: Record<string, unknown> = {},
  options: { issuer?: string; audience?: string; expiresIn?: string } = {},
): Promise<string> {
  return new SignJWT({
    email: "ada@example.com",
    name: "Ada",
    roles: ["viewer"],
    ...claims,
  })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setSubject("user-1")
    .setIssuer(options.issuer ?? config.issuer)
    .setAudience(options.audience ?? config.audience)
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? "15m")
    .sign(privateKey);
}

/**
 * A verifier that trusts the test key without a network call.
 *
 * @returns The verifier.
 */
function localVerifier(): TokenVerifier {
  // The key is supplied directly, so the verifier does not reach the
  // network during the tests.
  const key = createLocalJWKSet({ keys: [publicJwk] });

  return new TokenVerifier(config, key);
}

describe("TokenVerifier", () => {
  it("accepts a valid token and builds the principal", async () => {
    const verifier = localVerifier();

    const result = await verifier.verify(await sign());

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.principal.subject).toBe("user-1");
    expect(result.principal.email).toBe("ada@example.com");
    expect(result.principal.roles).toEqual(["viewer"]);
    expect(result.principal.scopes).toContain("users:read");
  });

  it("expands the roles into scopes", async () => {
    const verifier = localVerifier();

    const result = await verifier.verify(await sign({ roles: ["superuser"] }));

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.principal.scopes.length).toBeGreaterThan(5);
    expect(result.principal.scopes).toContain("platform:admin");
  });

  it("refuses a token from another issuer", async () => {
    const verifier = localVerifier();

    const result = await verifier.verify(await sign({}, { issuer: "https://evil.test.local" }));

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.reason).toBe("wrong_issuer");
  });

  it("refuses a token for another audience", async () => {
    const verifier = localVerifier();

    const result = await verifier.verify(await sign({}, { audience: "another-api" }));

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.reason).toBe("wrong_audience");
  });

  it("refuses an expired token", async () => {
    const verifier = localVerifier();

    const result = await verifier.verify(await sign({}, { expiresIn: "-1h" }));

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.reason).toBe("expired_token");
  });

  it("refuses a token that is not valid yet", async () => {
    const verifier = localVerifier();

    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setSubject("user-1")
      .setIssuer(config.issuer)
      .setAudience(config.audience)
      .setNotBefore("1h")
      .setExpirationTime("2h")
      .sign(privateKey);

    const result = await verifier.verify(token);

    expect(result.ok).toBe(false);
  });

  it("refuses a token signed by another key", async () => {
    const verifier = localVerifier();

    const other = await generateKeyPair("RS256", { extractable: true });

    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setSubject("user-1")
      .setIssuer(config.issuer)
      .setAudience(config.audience)
      .setExpirationTime("15m")
      .sign(other.privateKey);

    const result = await verifier.verify(token);

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.reason).toBe("invalid_token");
  });

  it("refuses a malformed token", async () => {
    const verifier = localVerifier();

    const result = await verifier.verify("not-a-token");

    expect(result.ok).toBe(false);
    if (result.ok) return;

    expect(result.reason).toBe("invalid_token");
  });
});

describe("classify", () => {
  it("recognises an expired token", () => {
    const result = classify({ code: "ERR_JWT_EXPIRED" });

    expect(result.reason).toBe("expired_token");
  });

  it("recognises a claim validation failure", () => {
    const result = classify({ code: "ERR_JWT_CLAIM_VALIDATION_FAILED" });

    expect(result.reason).toBe("invalid_token");
  });

  it("falls back to invalid for an unknown error", () => {
    const result = classify(new Error("something else"));

    expect(result.reason).toBe("invalid_token");
  });
});
