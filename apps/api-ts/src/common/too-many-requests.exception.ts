import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * The exception raised when a caller exceeds its rate limit.
 *
 * NestJS has no exception for the status, so the platform defines one
 * that carries the retry delay, so the caller knows when to try again.
 */
export class TooManyRequestsException extends HttpException {
  /**
   * @param response - The body of the response.
   */
  constructor(response: Record<string, unknown>) {
    super(response, HttpStatus.TOO_MANY_REQUESTS);
  }
}
