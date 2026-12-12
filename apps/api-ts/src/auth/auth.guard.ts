import { ForbiddenException, Inject, Injectable, UnauthorizedException } from "@nestjs/common";

import { TooManyRequestsException } from "../common/too-many-requests.exception.js";
import type { CanActivate, ExecutionContext } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import {
  RateLimiter,
  hasAllScopes,
  scopesForRoute,
  type AuthConfig,
  type Principal,
} from "@craft/auth-core";

import { TokenVerifier } from "./token.service.js";

/**
 * The guard that authenticates a request and checks its scopes.
 *
 * The token is verified before the handler runs, so an unauthorised
 * request never reaches the business logic. The scope requirement comes
 * from the shared route catalogue, so the contract is the same in every
 * runtime.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly limiter: RateLimiter;

  constructor(
    private readonly verifier: TokenVerifier,
    @Inject("AUTH_CONFIG") config: AuthConfig,
  ) {
    this.limiter = new RateLimiter(config.rateLimitPerMinute);
  }

  /**
   * Authenticate the request and check its scopes.
   *
   * @param context - The execution context.
   * @returns Whether the request may proceed.
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<
      FastifyRequest & { context?: { principal?: Principal } }
    >();

    const header = request.headers.authorization;
    if (!header || !header.toLowerCase().startsWith("bearer ")) {
      throw new UnauthorizedException({
        code: "missing_token",
        message: "An access token is required.",
      });
    }

    const token = header.slice("bearer ".length).trim();
    const result = await this.verifier.verify(token);

    if (!result.ok) {
      throw new UnauthorizedException({
        code: result.reason,
        message: result.message,
      });
    }

    const principal = result.principal;

    // The rate limit is applied per principal, so one client cannot
    // exhaust the service's capacity for the others.
    const limit = this.limiter.consume(principal.subject);
    if (!limit.allowed) {
      throw new TooManyRequestsException({
        code: "rate_limited",
        message: "The request rate limit has been exceeded.",
        retryAfterSeconds: Math.ceil((limit.resetAt - Date.now()) / 1000),
      });
    }

    const required = scopesForRoute(request.method, request.url);
    if (!hasAllScopes(principal, required)) {
      throw new ForbiddenException({
        code: "insufficient_scope",
        message: `The request requires the scope ${required.join(", ")}.`,
        required,
      });
    }

    // The principal is carried on the request's context, which the
    // framework shares between the guard and the handler.
    request.context = { ...request.context, principal };
    return true;
  }
}
