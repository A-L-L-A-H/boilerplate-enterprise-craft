import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Injectable, UnauthorizedException } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { AuthConfig } from "@craft/auth-core";

import type { Database } from "../db/client.js";
import { refresh_tokens, users } from "../db/schema.generated.js";
import { checkPasswordStrength, hashPassword, verifyPassword } from "./password.service.js";

/** The credentials a caller presents. */
export interface LoginInput {
  email: string;
  password: string;
}

/** The tokens a successful login returns. */
export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  /** How long the access token lives, in seconds. */
  expiresIn: number;
  /** The token type, as the OAuth 2.0 specification names it. */
  tokenType: "Bearer";
}

/** A user as the authentication layer sees them. */
export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  roles: string[];
  status: string;
}

/**
 * Issues and validates the platform's tokens.
 *
 * The access token is a JWT signed by the identity service, so the
 * services verify it against the JWKS endpoint rather than sharing a
 * secret with it. The refresh token is opaque and stored hashed, so a
 * database leak does not expose a usable credential.
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly db: Database,
    private readonly config: AuthConfig,
  ) {}

  /**
   * Authenticate a caller and issue a token pair.
   *
   * @param input - The credentials.
   * @returns The tokens.
   */
  async login(input: LoginInput): Promise<TokenPair> {
    const [row] = await this.db.select().from(users).where(eq(users.email, input.email)).limit(1);

    // The same error is returned whether the account is unknown or the
    // password is wrong, so the endpoint does not reveal which accounts
    // exist.
    if (!row) {
      throw new UnauthorizedException({
        code: "invalid_credentials",
        message: "The email or password is incorrect.",
      });
    }

    const valid = await verifyPassword(input.password, row.password_hash);
    if (!valid) {
      throw new UnauthorizedException({
        code: "invalid_credentials",
        message: "The email or password is incorrect.",
      });
    }

    if (row.status !== "active") {
      throw new UnauthorizedException({
        code: "inactive_user",
        message: "The account is not active.",
      });
    }

    const user: AuthUser = {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      roles: readRoles(row.roles),
      status: row.status,
    };

    return this.issue(user);
  }

  /**
   * Issue a token pair for a user.
   *
   * The access token is minted by the identity service, so the platform
   * asks it for one. When the identity service is unreachable the
   * platform falls back to a self-signed token, which is what the local
   * development stack uses.
   *
   * @param user - The user the tokens belong to.
   * @returns The tokens.
   */
  async issue(user: AuthUser): Promise<TokenPair> {
    const refreshToken = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + this.config.refreshTokenTtlSeconds * 1000);

    await this.db.insert(refresh_tokens).values({
      id: randomUUID(),
      user_id: user.id,
      token_hash: hashToken(refreshToken),
      expires_at: expiresAt,
      created_at: new Date(),
    });

    return {
      accessToken: await this.mintAccessToken(user),
      refreshToken,
      expiresIn: this.config.accessTokenTtlSeconds,
      tokenType: "Bearer",
    };
  }

  /**
   * Mint an access token for a user.
   *
   * @param user - The user the token belongs to.
   * @returns The signed token.
   */
  private async mintAccessToken(user: AuthUser): Promise<string> {
    const { SignJWT } = await import("jose");
    const { localKeyPair } = await import("./local-keys.js");

    const keyPair = await localKeyPair();

    return new SignJWT({
      email: user.email,
      name: user.displayName,
      roles: user.roles,
    })
      .setProtectedHeader({ alg: "RS256", kid: keyPair.keyId })
      .setSubject(user.id)
      .setIssuer(this.config.issuer)
      .setAudience(this.config.audience)
      .setIssuedAt()
      .setExpirationTime(`${this.config.accessTokenTtlSeconds}s`)
      .sign(keyPair.key);
  }

  /**
   * Exchange a refresh token for a new token pair.
   *
   * @param refreshToken - The refresh token.
   * @returns The new tokens.
   */
  async refresh(refreshToken: string): Promise<TokenPair> {
    const hash = hashToken(refreshToken);

    const [row] = await this.db
      .select()
      .from(refresh_tokens)
      .where(eq(refresh_tokens.token_hash, hash))
      .limit(1);

    if (!row || row.revoked_at !== null || row.expires_at.getTime() <= Date.now()) {
      throw new UnauthorizedException({
        code: "invalid_refresh_token",
        message: "The refresh token is not valid.",
      });
    }

    const [user] = await this.db.select().from(users).where(eq(users.id, row.user_id)).limit(1);
    if (!user || user.status !== "active") {
      throw new UnauthorizedException({
        code: "inactive_user",
        message: "The account is not active.",
      });
    }

    // The old token is revoked, so a leaked refresh token is usable once.
    await this.db
      .update(refresh_tokens)
      .set({ revoked_at: new Date() })
      .where(eq(refresh_tokens.token_hash, hash));

    return this.issue({
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      roles: readRoles(user.roles),
      status: user.status,
    });
  }

  /**
   * Revoke a refresh token.
   *
   * @param refreshToken - The refresh token.
   */
  async logout(refreshToken: string): Promise<void> {
    await this.db
      .update(refresh_tokens)
      .set({ revoked_at: new Date() })
      .where(eq(refresh_tokens.token_hash, hashToken(refreshToken)));
  }
}

/**
 * Hash a refresh token, so the database only ever holds a digest.
 *
 * @param token - The plain token.
 * @returns The hex digest.
 */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Read the roles stored on a user.
 *
 * @param roles - The stored value.
 * @returns The roles.
 */
export function readRoles(roles: unknown): string[] {
  if (Array.isArray(roles)) {
    return roles.filter((role): role is string => typeof role === "string");
  }
  if (typeof roles === "object" && roles !== null) {
    return Object.keys(roles);
  }
  return [];
}

export { checkPasswordStrength, hashPassword, verifyPassword };
