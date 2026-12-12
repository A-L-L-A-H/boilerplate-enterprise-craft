import type { AuthConfig, Principal, RoleCatalogue } from "./types.js";
import { DEFAULT_AUTH_CONFIG } from "./types.js";

/**
 * The role catalogue, loaded from `roles.json`.
 *
 * The file is the source of truth, so the four runtimes cannot disagree
 * about which scope a role grants.
 */
import roleCatalogue from "../roles.json" with { type: "json" };

/** The shared role catalogue. */
export const ROLES = roleCatalogue as unknown as RoleCatalogue;

/**
 * Expand a set of roles into the scopes they grant.
 *
 * A role that grants `*` holds every scope the platform knows. The
 * expansion is transitive and de-duplicated, so a caller never has to
 * know which role granted which scope.
 *
 * @param roles - The roles the principal holds.
 * @param catalogue - The role catalogue.
 * @returns The scopes the roles grant.
 */
export function scopesForRoles(
  roles: readonly string[],
  catalogue: RoleCatalogue = ROLES,
): string[] {
  const scopes = new Set<string>();
  const known = new Set(Object.keys(catalogue.scopes));

  for (const role of roles) {
    const definition = catalogue.roles[role];
    if (!definition) continue;

    for (const scope of definition.scopes) {
      if (scope === "*") {
        for (const every of known) scopes.add(every);
        continue;
      }
      scopes.add(scope);
    }
  }

  return [...scopes].sort();
}

/**
 * Build the principal a token describes.
 *
 * The scopes are the union of the scopes on the token and the scopes its
 * roles grant, so a caller can grant a scope either way.
 *
 * @param claims - The claims the token carries.
 * @param catalogue - The role catalogue.
 * @returns The principal.
 */
export function principalFromClaims(
  claims: {
    sub: string;
    email?: string;
    roles?: string[];
    scopes?: string[];
    tenant?: string;
  },
  catalogue: RoleCatalogue = ROLES,
): Principal {
  const roles = claims.roles ?? [];
  const scopes = new Set<string>([
    ...scopesForRoles(roles, catalogue),
    ...(claims.scopes ?? []),
  ]);

  return {
    subject: claims.sub,
    email: claims.email,
    roles,
    scopes: [...scopes].sort(),
    tenant: claims.tenant,
  };
}

/**
 * Check whether a principal holds a scope.
 *
 * @param principal - The principal making the request.
 * @param required - The scope the route requires.
 * @returns Whether the principal holds it.
 */
export function hasScope(principal: Principal, required: string): boolean {
  if (required === "") return true;
  return principal.scopes.includes(required);
}

/**
 * Check whether a principal holds every one of the required scopes.
 *
 * @param principal - The principal making the request.
 * @param required - The scopes the route requires.
 * @returns Whether the principal holds all of them.
 */
export function hasAllScopes(principal: Principal, required: readonly string[]): boolean {
  return required.every((scope) => hasScope(principal, scope));
}

/**
 * Check whether a principal holds a role.
 *
 * @param principal - The principal making the request.
 * @param role - The role the route requires.
 * @returns Whether the principal holds it.
 */
export function hasRole(principal: Principal, role: string): boolean {
  return principal.roles.includes(role);
}

/**
 * The scopes a route requires.
 *
 * The lookup is by method and path, with the path parameters collapsed, so
 * `/v1/users/{id}` matches a request to `/v1/users/abc`.
 *
 * @param method - The HTTP method.
 * @param path - The request path.
 * @param catalogue - The role catalogue.
 * @returns The required scopes.
 */
export function scopesForRoute(
  method: string,
  path: string,
  catalogue: RoleCatalogue = ROLES,
): string[] {
  const normalised = normalisePath(path);
  const exact = catalogue.routeScopes[`${method.toUpperCase()} ${normalised}`];
  if (exact) return exact;

  // A path with parameters is matched by collapsing the segments, so
  // `/v1/users/abc` resolves to `/v1/users/{id}`.
  const segments = normalised.split("/").filter(Boolean);
  for (const [key, scopes] of Object.entries(catalogue.routeScopes)) {
    const separator = key.indexOf(" ");
    if (separator < 0) continue;

    const keyMethod = key.slice(0, separator);
    const keyPath = key.slice(separator + 1);

    if (keyMethod !== method.toUpperCase()) continue;

    const keySegments = keyPath.split("/").filter(Boolean);
    if (keySegments.length !== segments.length) continue;

    const matches = keySegments.every((segment, index) =>
      segment.startsWith("{") ? true : segment === segments[index],
    );
    if (matches) return scopes;
  }

  return [];
}

/**
 * Collapse a request path into the shape the catalogue uses.
 *
 * @param path - The request path.
 * @returns The normalised path.
 */
export function normalisePath(path: string): string {
  const withoutQuery = path.split("?")[0] ?? path;
  const trimmed = withoutQuery.replace(/\/+$/, "");
  return trimmed.length === 0 ? "/" : trimmed;
}

/**
 * Read the authentication configuration from the environment.
 *
 * The configuration is validated once, so a misconfigured deployment fails
 * at boot rather than at the first request.
 *
 * @param source - The environment to read from.
 * @returns The configuration.
 */
export function loadAuthConfig(source: NodeJS.ProcessEnv = process.env): AuthConfig {
  const number = (key: string, fallback: number): number => {
    const raw = source[key];
    if (raw === undefined || raw === "") return fallback;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) {
      throw new Error(`${key} must be an integer, got "${raw}"`);
    }
    return parsed;
  };

  return {
    issuer: source["AUTH_ISSUER"] ?? DEFAULT_AUTH_CONFIG.issuer,
    audience: source["AUTH_AUDIENCE"] ?? DEFAULT_AUTH_CONFIG.audience,
    jwksUri: source["AUTH_JWKS_URI"] ?? DEFAULT_AUTH_CONFIG.jwksUri,
    accessTokenTtlSeconds: number(
      "AUTH_ACCESS_TOKEN_TTL_SECONDS",
      DEFAULT_AUTH_CONFIG.accessTokenTtlSeconds,
    ),
    refreshTokenTtlSeconds: number(
      "AUTH_REFRESH_TOKEN_TTL_SECONDS",
      DEFAULT_AUTH_CONFIG.refreshTokenTtlSeconds,
    ),
    rateLimitPerMinute: number(
      "AUTH_RATE_LIMIT_PER_MINUTE",
      DEFAULT_AUTH_CONFIG.rateLimitPerMinute,
    ),
    clockSkewSeconds: number(
      "AUTH_CLOCK_SKEW_SECONDS",
      DEFAULT_AUTH_CONFIG.clockSkewSeconds,
    ),
  };
}
