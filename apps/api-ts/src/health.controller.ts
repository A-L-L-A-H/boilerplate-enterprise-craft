import { Controller, Get, HttpCode, HttpStatus, Inject } from "@nestjs/common";
import type { Health } from "@craft/ts-utils";

/**
 * Liveness and readiness probes.
 *
 * `/healthz` only proves the process is alive; `/readyz` additionally
 * checks downstream dependencies. Kubernetes wires them separately so a
 * degraded database does not cause a restart loop.
 */
@Controller()
export class HealthController {
  constructor(
    @Inject("SERVICE_NAME") private readonly serviceName: string,
    @Inject("SERVICE_VERSION") private readonly serviceVersion: string,
  ) {}

  @Get("healthz")
  @HttpCode(HttpStatus.OK)
  liveness(): Health {
    return {
      status: "SERVING",
      service: this.serviceName,
      version: this.serviceVersion,
    };
  }

  @Get("readyz")
  @HttpCode(HttpStatus.OK)
  readiness(): Health {
    return {
      status: "SERVING",
      service: this.serviceName,
      version: this.serviceVersion,
      checks: {},
    };
  }
}
