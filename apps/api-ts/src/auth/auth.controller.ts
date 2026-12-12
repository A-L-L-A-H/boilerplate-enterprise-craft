import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, UseGuards } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import type { Principal } from "@craft/auth-core";

import { AuthGuard } from "./auth.guard.js";
import { AuthService, type LoginInput } from "./auth.service.js";

/**
 * The authentication endpoints.
 *
 * The login and refresh routes are open, because a caller cannot present
 * a token before it has one. The remaining routes need a token.
 */
@Controller("v1/auth")
export class AuthController {
  // The login and refresh routes are open, because a caller cannot
  // present a token before it has one.
  constructor(private readonly auth: AuthService) {}

  /**
   * Exchange credentials for a token pair.
   */
  @Post("login")
  @HttpCode(HttpStatus.OK)
  async login(@Body() body: LoginInput) {
    return this.auth.login({
      email: String(body?.email ?? "").trim().toLowerCase(),
      password: String(body?.password ?? ""),
    });
  }

  /**
   * Exchange a refresh token for a new token pair.
   */
  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  async refresh(@Body() body: { refreshToken?: string }) {
    return this.auth.refresh(String(body?.refreshToken ?? ""));
  }

  /**
   * Revoke a refresh token.
   */
  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Body() body: { refreshToken?: string }): Promise<void> {
    await this.auth.logout(String(body?.refreshToken ?? ""));
  }

  /**
   * Describe the authenticated caller.
   */
  @Get("me")
  @UseGuards(AuthGuard)
  me(@Req() request: FastifyRequest & { context?: { principal?: Principal } }) {
    const principal = request.context?.principal;
    return {
      subject: principal?.subject,
      email: principal?.email,
      roles: principal?.roles,
      scopes: principal?.scopes,
      tenant: principal?.tenant,
    };
  }
}
