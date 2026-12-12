import "reflect-metadata";

import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { createLogger } from "@craft/ts-logging";
import { loadServiceEnv } from "@craft/ts-utils";

import { AppModule } from "./app.module.js";
import { HealthController } from "./health.controller.js";
import { PinoLoggerService } from "./logger.service.js";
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
  app.enableShutdownHooks();

  await app.listen({ host: env.HOST, port: env.PORT });

  logger.info(
    { port: env.PORT, host: env.HOST, env: env.DEPLOYMENT_ENVIRONMENT },
    "craft api-ts listening",
  );

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, "shutting down");
    await app.close();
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
