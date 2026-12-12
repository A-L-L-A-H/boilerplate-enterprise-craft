import { Catch, HttpException, HttpStatus, Logger } from "@nestjs/common";
import type { ArgumentsHost, ExceptionFilter } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";

/**
 * The exception filter that turns an error into the platform's error
 * envelope.
 *
 * Without it, Nest logs an empty message and the caller gets a bare
 * `500`, which makes a failure impossible to diagnose from the logs.
 */
@Catch()
export class PlatformExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(PlatformExceptionFilter.name);

  /**
   * Handle an exception.
   *
   * @param exception - The exception that was raised.
   * @param host - The execution context.
   */
  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<FastifyRequest>();
    const reply = context.getResponse<FastifyReply>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const body = this.describe(exception);

    if (status >= 500) {
      this.logger.error(
        `${request.method} ${request.url} failed: ${body.message}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    } else {
      this.logger.warn(`${request.method} ${request.url} refused: ${body.message}`);
    }

    reply.code(status).send({
      statusCode: status,
      message: body.message,
      ...(body.code ? { code: body.code } : {}),
      ...(body.details ? { details: body.details } : {}),
    });
  }

  /**
   * Describe an exception for the caller.
   *
   * The internal detail stays out of the response, so an error message
   * never leaks the shape of the system.
   *
   * @param exception - The exception that was raised.
   * @returns The message, the code and any details.
   */
  private describe(exception: unknown): { message: string; code?: string; details?: unknown } {
    if (exception instanceof HttpException) {
      const payload = exception.getResponse();

      if (typeof payload === "string") {
        return { message: payload };
      }

      const record = payload as { message?: unknown; code?: unknown; details?: unknown };
      const message =
        typeof record.message === "string"
          ? record.message
          : Array.isArray(record.message)
            ? record.message.join(", ")
            : exception.message;

      return {
        message,
        code: typeof record.code === "string" ? record.code : undefined,
        details: record.details,
      };
    }

    if (exception instanceof Error) {
      return { message: exception.message };
    }

    return { message: "An unexpected error occurred." };
  }
}
