import { Module } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { loadAuthConfig, type AuthConfig } from "@craft/auth-core";

import { AuthController } from "./auth/auth.controller.js";
import { connect, type Database } from "./db/client.js";
import { AuthGuard } from "./auth/auth.guard.js";
import { AuthService } from "./auth/auth.service.js";
import { TokenVerifier } from "./auth/token.service.js";
import { HealthController } from "./health.controller.js";
import { MetricsController } from "./observability/metrics.controller.js";
import { MetricsRegistry } from "./observability/metrics.js";
import { MetricsInterceptor } from "./observability/metrics.interceptor.js";
import { UsersController } from "./users.controller.js";
import { UsersService } from "./users.service.js";

@Module({
  controllers: [HealthController, UsersController, AuthController, MetricsController],
  providers: [
    {
      // The database client is opened once and shared by the services.
      provide: "DATABASE",
      useFactory: () => {
        const url = process.env["DATABASE_URL"];
        if (!url) {
          throw new Error("DATABASE_URL is required");
        }
        return connect(url).db;
      },
    },
    {
      provide: AuthService,
      useFactory: (db: Database) => new AuthService(db, loadAuthConfig()),
      inject: ["DATABASE"],
    },
    {
      provide: UsersService,
      useFactory: (db: Database) => new UsersService(db),
      inject: ["DATABASE"],
    },
    {
      provide: TokenVerifier,
      useFactory: () => new TokenVerifier(loadAuthConfig()),
    },
    {
      provide: "AUTH_CONFIG",
      useValue: loadAuthConfig(),
    },
    {
      // The guard is provided by a factory, so the verifier it needs is
      // injected rather than constructed.
      provide: AuthGuard,
      useFactory: (verifier: TokenVerifier, config: AuthConfig) =>
        new AuthGuard(verifier, config),
      inject: [TokenVerifier, "AUTH_CONFIG"],
    },
    {
      provide: MetricsRegistry,
      useFactory: () =>
        new MetricsRegistry(process.env["SERVICE_NAME"] ?? "api-ts"),
    },
    {
      // The interceptor is registered globally, so every route reports
      // its metrics.
      provide: APP_INTERCEPTOR,
      useFactory: (registry: MetricsRegistry) => new MetricsInterceptor(registry),
      inject: [MetricsRegistry],
    },
    {
      provide: "SERVICE_NAME",
      useValue: process.env["SERVICE_NAME"] ?? "api-ts",
    },
    {
      provide: "SERVICE_VERSION",
      useValue: process.env["SERVICE_VERSION"] ?? "0.0.0",
    },
  ],
})
export class AppModule {}
