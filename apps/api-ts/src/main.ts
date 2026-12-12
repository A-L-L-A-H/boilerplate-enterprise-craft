import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { createLogger } from "@craft/ts-logging";
import { loadServiceEnv } from "@craft/ts-utils";

import { AppModule } from "./app.module.js";
import { PlatformExceptionFilter } from "./common/exception.filter.js";

import { PinoLoggerService } from "./logger.service.js";
import { ensureSuperuser } from "./auth/superuser.js";
import { connect } from "./db/client.js";
import { reconcile } from "./db/reconcile.generated.js";
import { HealthController } from "./health.controller.js";
import { startTelemetry } from "./otel.js";

async function bootstrap(): Promise<void> {
  const env = loadServiceEnv();

  // Telemetry must be initialised before NestJS loads instrumented modules.
  const telemetry = startTelemetry();

  const logger = createLogger({
    serviceName: env.SERVICE_NAME,
    serviceVersion: env.SERVICE_VERSION,
    deploymentEnvironment: env.DEPLOYMENT_ENVIRONMENT,
    level: env.LOG_LEVEL,
  });

  // The database is opened before the application starts, so the schema is
  // reconciled and the superuser exists before the first request.
  const databaseUrl = env.DATABASE_URL;
  let closeDatabase: (() => Promise<void>) | undefined;

  if (databaseUrl) {
    const connection = connect(databaseUrl);
    closeDatabase = connection.close;

    await reconcile(connection.db);
    logger.info("database schema reconciled");

    const superuser = await ensureSuperuser(
      connection.db,
      {
        email: process.env["SUPERUSER_EMAIL"] ?? "admin@craft.local",
        password: process.env["SUPERUSER_PASSWORD"] ?? "",
        displayName: process.env["SUPERUSER_DISPLAY_NAME"] ?? "Craft Administrator",
      },
      logger,
    );

    logger.info({ email: superuser.email, created: superuser.created }, "superuser ready");
  } else {
    logger.warn("no DATABASE_URL configured, running without persistence");
  }

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({
      logger: false,
      trustProxy: true,
      bodyLimit: 1024 * 1024,
    }),
    { bufferLogs: false },
  );

  app.useLogger(new PinoLoggerService(logger));
  app.useGlobalFilters(new PlatformExceptionFilter());

  app.enableShutdownHooks();

  await app.listen({ host: env.HOST, port: env.PORT });

  logger.info(
    { port: env.PORT, host: env.HOST, env: env.DEPLOYMENT_ENVIRONMENT },
    "craft api-ts listening",
  );

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, "shutting down");
    await app.close();
    await closeDatabase?.();
    await telemetry.shutdown();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

void bootstrap().catch((error: unknown) => {
  console.error("failed to start api-ts", error);
  process.exit(1);
});

// Re-exported so tests can construct the app without binding a port.
export { HealthController };
