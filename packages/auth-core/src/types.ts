/**
 * The authentication contract.
 *
 * These types are shared by every runtime: the claims a token carries, the
 * scopes a role grants, and the configuration that decides how a token is
 * verified. The other three runtimes implement the same rules, so a
 * token accepted in one service is accepted in all of them.
 */

/** The claims a Craft access token carries. */
export interface AccessTokenClaims {
  /** Subject: the user's identifier. */
  sub: string;
  /** The user's email address. */
  email?: string;
  /** The user's display name. */
  name?: string;
  /** The roles the user holds. */
  roles?: string[];
  /** The scopes granted directly on the token. */
  scopes?: string[];
  /** The tenant the user operates in. */
  tenant?: string;
  /** Issued-at, in seconds since the epoch. */
  iat?: number;
  /** Expiry, in seconds since the epoch. */
  exp?: number;
  /** Not-before, in seconds since the epoch. */
  nbf?: number;
  /** The token's unique identifier, used for revocation. */
  jti?: string;
  /** The issuer. */
  iss?: string;
  /** The audience. */
  aud?: string | string[];
}

/** The principal a request runs as. */
export interface Principal {
  /** The user's identifier. */
  subject: string;
  /** The user's email address. */
  email?: string;
  /** The roles the user holds. */
  roles: string[];
  /** The scopes the user effectively holds, after the roles are expanded. */
  scopes: string[];
  /** The tenant the user operates in. */
  tenant?: string;
}

/** The role catalogue, as declared in `roles.json`. */
export interface RoleCatalogue {
  /** Every scope the platform knows. */
  scopes: Record<string, string>;
  /** Every role, with the scopes it grants. */
  roles: Record<string, { description: string; scopes: string[] }>;
  /** The scopes each route requires. */
  routeScopes: Record<string, string[]>;
}

/** The configuration that decides how a token is verified. */
export interface AuthConfig {
  /** The expected issuer. */
  issuer: string;
  /** The expected audience. */
  audience: string;
  /** The URL of the JWKS endpoint. */
  jwksUri: string;
  /** How long an access token lives, in seconds. */
  accessTokenTtlSeconds: number;
  /** How long a refresh token lives, in seconds. */
  refreshTokenTtlSeconds: number;
  /** How many requests a principal may make per minute. */
  rateLimitPerMinute: number;
  /** The clock skew tolerated when checking the expiry, in seconds. */
  clockSkewSeconds: number;
}

/** Why a token was refused. */
export type AuthFailureReason =
  | "missing_token"
  | "invalid_token"
  | "expired_token"
  | "not_yet_valid"
  | "wrong_issuer"
  | "wrong_audience"
  | "insufficient_scope"
  | "inactive_user";

/** The outcome of an authentication attempt. */
export type AuthResult =
  | { ok: true; principal: Principal }
  | { ok: false; reason: AuthFailureReason; message: string };

/** The configuration used when nothing else is set. */
export const DEFAULT_AUTH_CONFIG: AuthConfig = {
  issuer: "https://auth.craft.local",
  audience: "craft-api",
  jwksUri: "http://localhost:8085/.well-known/jwks.json",
  accessTokenTtlSeconds: 900,
  refreshTokenTtlSeconds: 60 * 60 * 24 * 30,
  rateLimitPerMinute: 120,
  clockSkewSeconds: 30,
};
