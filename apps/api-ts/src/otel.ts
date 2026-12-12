import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { startNodeSdk } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace";

/**
 * OpenTelemetry bootstrap.
 *
 * Must be imported before any instrumented module (NestJS, Fastify, Prisma)
 * so auto-instrumentation patches are applied in time.
 *
 * When no OTLP endpoint is configured the SDK still starts, which keeps
 * local development and unit tests free of a collector dependency.
 */
export function startTelemetry(): { shutdown: () => Promise<void> } {
  const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;

  return startNodeSdk({
    resourceAttributes: {
      "service.name": process.env.SERVICE_NAME ?? "api-ts",
      "service.version": process.env.SERVICE_VERSION ?? "0.0.0",
      "deployment.environment": process.env.DEPLOYMENT_ENVIRONMENT ?? "local",
    },
    spanProcessors: otlpEndpoint
      ? [
          new BatchSpanProcessor({
            exporter: new OTLPTraceExporter({ url: `${otlpEndpoint}/v1/traces` }),
          }),
        ]
      : [],
    metricReaders: otlpEndpoint
      ? [
          new PeriodicExportingMetricReader({
            exporter: new OTLPMetricExporter({ url: `${otlpEndpoint}/v1/metrics` }),
            exportIntervalMillis: 30_000,
          }),
        ]
      : [],
    instrumentations: [
      getNodeAutoInstrumentations({
        "@opentelemetry/instrumentation-fs": { enabled: false },
      }),
    ],
  });
}
