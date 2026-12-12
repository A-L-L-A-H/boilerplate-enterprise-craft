import { Controller, Get, Header } from "@nestjs/common";

import { MetricsRegistry } from "./metrics.js";

/**
 * The metrics endpoint.
 *
 * The exposition format is what Prometheus scrapes, so the endpoint is
 * open: a scraper has no principal.
 */
@Controller()
export class MetricsController {
  constructor(private readonly registry: MetricsRegistry) {}

  /**
   * The service's metrics.
   */
  @Get("metrics")
  @Header("content-type", "text/plain; version=0.0.4; charset=utf-8")
  metrics(): string {
    return this.registry.render();
  }
}
