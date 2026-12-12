import { context as otelContext, trace, SpanStatusCode } from "@opentelemetry/api";
import pino, { type Logger } from "pino";

const REDACTED_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  "password",
  "token",
  "secret",
  "creditCardNumber",
  "*.password",
  "*.token",
  "*.secret",
];

export interface LoggerOptions {
  serviceName: string;
  serviceVersion: string;
  deploymentEnvironment: string;
  level?: string;
  enabled?: boolean;
}

/**
 * Creates the canonical structured logger for a Node service.
 *
 * Every log line carries the active OpenTelemetry trace and span ids so
 * logs can be correlated with traces in the backend.
 */
export function createLogger(options: LoggerOptions): Logger {
  const level = options.enabled === false ? "silent" : (options.level ?? "info");

  return pino({
    name: options.serviceName,
    level,
    base: {
      "service.name": options.serviceName,
      "service.version": options.serviceVersion,
      "deployment.environment": options.deploymentEnvironment,
    },
    redact: { paths: REDACTED_PATHS, censor: "[REDACTED]" },
    mixin() {
      const span = trace.getSpan(otelContext.active());
      if (!span) return {};
      const spanContext = span.spanContext();
      return {
        traceId: spanContext.traceId,
        spanId: spanContext.spanId,
        "trace.flags": spanContext.traceFlags,
      };
    },
    formatters: {
      level(label) {
        return { level: label };
      },
    },
  });
}

/**
 * Logs an exception at error level and marks the active span as failed
 * so the error is visible in trace detail views.
 */
export function logError(
  logger: Logger,
  error: unknown,
  extra: Record<string, unknown> = {},
): void {
  const err =
    error instanceof Error
      ? error
      : new Error(typeof error === "string" ? error : JSON.stringify(error));

  const span = trace.getSpan(otelContext.active());
  if (span) {
    span.recordException(err);
    span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
  }

  logger.error(
    { ...extra, err: { type: err.name, message: err.message, stack: err.stack } },
    err.message,
  );
}
