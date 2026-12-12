import { Injectable } from "@nestjs/common";
import type { CallHandler, ExecutionContext, NestInterceptor } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { Observable } from "rxjs";
import { tap } from "rxjs/operators";

import { MetricsRegistry } from "./metrics.js";

/**
 * The interceptor that records the request metrics.
 *
 * The route is the route pattern rather than the path, so the metrics
 * are not split across every identifier a request carries.
 */
@Injectable()
export class MetricsInterceptor implements NestInterceptor {
  constructor(private readonly registry: MetricsRegistry) {}

  /**
   * Record the request once it has been handled.
   *
   * @param context - The execution context.
   * @param next - The handler.
   * @returns The response.
   */
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const started = process.hrtime.bigint();

    this.registry.startRequest();

    return next.handle().pipe(
      tap({
        next: () => {
          const elapsed = Number(process.hrtime.bigint() - started) / 1_000_000_000;
          const route = this.routeOf(request);
          const code =
            context.switchToHttp().getResponse<{ statusCode?: number }>().statusCode ?? 200;

          this.registry.recordRequest(request.method, route, code, elapsed);
          this.registry.finishRequest();
        },
        error: () => {
          const elapsed = Number(process.hrtime.bigint() - started) / 1_000_000_000;
          const route = this.routeOf(request);

          this.registry.recordRequest(request.method, route, 500, elapsed);
          this.registry.finishRequest();
        },
      }),
    );
  }

  /**
   * The route pattern of a request.
   *
   * @param request - The request.
   * @returns The pattern, or the path when the framework did not expose
   *   one.
   */
  private routeOf(request: FastifyRequest): string {
    const routerPath = (request as unknown as { routerPath?: string }).routerPath;
    return routerPath ?? request.url.split("?")[0] ?? request.url;
  }
}
