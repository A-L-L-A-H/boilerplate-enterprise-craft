import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import type { AuthConfig, AuthResult, Principal } from "@craft/auth-core";
import { principalFromClaims } from "@craft/auth-core";

/**
 * Verifies the access tokens the platform accepts.
 *
 * The keys come from a JWKS endpoint, so a key rotation does not require a
 * restart: an unknown key id makes the client fetch the set again.
 */
export class TokenVerifier {
  private readonly jwks: Uint8Array | JWTVerifyGetKey;

  constructor(
    private readonly config: AuthConfig,
    jwks?: Uint8Array | JWTVerifyGetKey,
  ) {
    this.jwks =
      jwks ??
      createRemoteJWKSet(new URL(config.jwksUri), {
        cooldownDuration: 30_000,
        cacheMaxAge: 10 * 60_000,
        timeoutDuration: 5_000,
      });
  }

  /**
   * Verify a bearer token and build the principal it describes.
   *
   * @param token - The raw token.
   * @returns The result of the verification.
   */
  async verify(token: string): Promise<AuthResult> {
    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: this.config.issuer,
        audience: this.config.audience,
        clockTolerance: this.config.clockSkewSeconds,
      });

      return { ok: true, principal: this.toPrincipal(payload) };
    } catch (error) {
      return { ok: false, ...classify(error) };
    }
  }

  /**
   * Build the principal from the verified claims.
   *
   * @param payload - The verified claims.
   * @returns The principal.
   */
  private toPrincipal(payload: JWTPayload): Principal {
    const roles = Array.isArray(payload["roles"])
      ? payload["roles"].filter((role): role is string => typeof role === "string")
      : [];

    const scopes = Array.isArray(payload["scopes"])
      ? payload["scopes"].filter((scope): scope is string => typeof scope === "string")
      : [];

    const email = typeof payload["email"] === "string" ? payload["email"] : undefined;
    const tenant = typeof payload["tenant"] === "string" ? payload["tenant"] : undefined;

    return principalFromClaims({
      sub: payload.sub ?? "",
      email,
      roles,
      scopes,
      tenant,
    });
  }
}

/**
 * Turn a verification error into a result the caller can act on.
 *
 * The reasons are stable, so the same failure is reported the same way in
 * every runtime.
 *
 * @param error - The error the verification raised.
 * @returns The reason and the message.
 */
export function classify(error: unknown): {
  reason:
    | "invalid_token"
    | "expired_token"
    | "not_yet_valid"
    | "wrong_issuer"
    | "wrong_audience";
  message: string;
} {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";

  const message = error instanceof Error ? error.message : String(error);

  // The library reports the expiry through its own code, and a claim that
  // did not hold through the message.
  if (code === "ERR_JWT_EXPIRED" || /"exp" claim/i.test(message)) {
    return { reason: "expired_token", message: "The access token has expired." };
  }

  if (code === "ERR_JWT_CLAIM_VALIDATION_FAILED") {
    if (/unexpected "iss" claim/i.test(message)) {
      return {
        reason: "wrong_issuer",
        message: "The access token was issued by another party.",
      };
    }
    if (/unexpected "aud" claim/i.test(message)) {
      return {
        reason: "wrong_audience",
        message: "The access token is for another audience.",
      };
    }
    if (/"nbf" claim/i.test(message)) {
      return { reason: "not_yet_valid", message: "The access token is not valid yet." };
    }
    if (/"exp" claim/i.test(message)) {
      return { reason: "expired_token", message: "The access token has expired." };
    }

    return { reason: "invalid_token", message: "The access token claims are not valid." };
  }

  if (/"nbf" claim/i.test(message)) {
    return { reason: "not_yet_valid", message: "The access token is not valid yet." };
  }

  return { reason: "invalid_token", message: "The access token could not be verified." };
}
