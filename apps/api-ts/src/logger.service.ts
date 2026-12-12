import type { LogLevel } from "@nestjs/common";
import type { LoggerService } from "@nestjs/common";
import type { Logger } from "pino";

/**
 * Bridges NestJS' internal logger to the shared pino logger so that
 * framework logs and application logs share one format and one trace
 * context.
 */
export class PinoLoggerService implements LoggerService {
  constructor(private readonly logger: Logger) {}

  log(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.info(this.format(message, optionalParams));
  }

  error(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.error(this.format(message, optionalParams));
  }

  warn(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.warn(this.format(message, optionalParams));
  }

  debug(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.debug(this.format(message, optionalParams));
  }

  verbose(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.trace(this.format(message, optionalParams));
  }

  fatal(message: unknown, ...optionalParams: unknown[]): void {
    this.logger.fatal(this.format(message, optionalParams));
  }

  setLogLevels(_levels: LogLevel[]): void {
    // Log level is controlled by the LOG_LEVEL environment variable and
    // applied when the pino logger is constructed.
  }

  private format(message: unknown, optionalParams: unknown[]): string {
    const extra = optionalParams
      .filter((param) => param !== undefined)
      .map((param) => (typeof param === "string" ? param : JSON.stringify(param)))
      .join(" ");
    const base = typeof message === "string" ? message : JSON.stringify(message);
    return extra ? `${base} ${extra}` : base;
  }
}
