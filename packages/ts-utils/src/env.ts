import { z } from "zod";

/**
 * Environment contract for every Node service in the monorepo.
 * Validated once at boot so a misconfigured deployment fails fast
 * instead of surfacing as a runtime 500.
 */
export const ServiceEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  SERVICE_NAME: z.string().min(1).default("craft-service"),
  SERVICE_VERSION: z.string().min(1).default("0.0.0"),
  DEPLOYMENT_ENVIRONMENT: z.enum(["local", "dev", "staging", "production"]).default("local"),
  LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error", "fatal"]).default("info"),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().url().optional(),
  OTEL_TRACES_SAMPLER_ARG: z.string().default("1.0"),
  OTEL_LOG_LEVEL: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  REDIS_URL: z.string().optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(8090),
  HOST: z.string().default("0.0.0.0"),
});

export type ServiceEnv = z.infer<typeof ServiceEnvSchema>;

export function loadServiceEnv(source: NodeJS.ProcessEnv = process.env): ServiceEnv {
  const parsed = ServiceEnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return parsed.data;
}
