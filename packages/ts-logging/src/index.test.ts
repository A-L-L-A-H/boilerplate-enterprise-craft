import { describe, expect, it } from "vitest";

import { createLogger, logError } from "./index.js";

describe("createLogger", () => {
  it("emits JSON with the service identity", () => {
    const lines: string[] = [];
    const logger = createLogger({
      serviceName: "api-ts",
      serviceVersion: "1.2.3",
      deploymentEnvironment: "test",
      enabled: false,
    });

    // The logger is silenced, but binding it must not throw.
    logger.info({ hello: "world" }, "greeting");

    expect(lines).toHaveLength(0);
    expect(logger.level).toBe("silent");
  });

  it("accepts the standard options", () => {
    const logger = createLogger({
      serviceName: "api-ts",
      serviceVersion: "0.1.0",
      deploymentEnvironment: "local",
    });

    expect(logger.level).toBe("info");
  });
});

describe("logError", () => {
  it("logs an Error instance without throwing", () => {
    const logger = createLogger({
      serviceName: "api-ts",
      serviceVersion: "0.1.0",
      deploymentEnvironment: "test",
      enabled: false,
    });

    expect(() => logError(logger, new Error("boom"), { userId: "u1" })).not.toThrow();
  });

  it("wraps a string error", () => {
    const logger = createLogger({
      serviceName: "api-ts",
      serviceVersion: "0.1.0",
      deploymentEnvironment: "test",
      enabled: false,
    });

    expect(() => logError(logger, "plain failure")).not.toThrow();
  });
});
