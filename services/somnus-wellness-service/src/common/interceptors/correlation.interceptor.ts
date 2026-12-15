import {
  type CallHandler,
  type ExecutionContext,
  Inject,
  Injectable,
  type NestInterceptor,
} from "@nestjs/common";
import { generateCorrelationId, type Logger } from "@somnus/observability";
import type { FastifyReply, FastifyRequest } from "fastify";
import { type Observable, tap } from "rxjs";

export const CORRELATION_LOGGER = "CORRELATION_LOGGER";
export const CORRELATION_ID_HEADER = "x-correlation-id";

const VALID_CORRELATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Validates the incoming x-correlation-id, falls back to a fresh one when it is
 * missing or malformed, sets it on the request and the response, and binds a
 * child logger per request. Logs method and path only: never a body or a query.
 */
@Injectable()
export class CorrelationInterceptor implements NestInterceptor {
  private readonly baseLogger: Logger;

  constructor(@Inject(CORRELATION_LOGGER) baseLogger: Logger) {
    this.baseLogger = baseLogger;
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<FastifyRequest & { correlationId?: string; somnusLog?: Logger }>();
    const res = http.getResponse<FastifyReply>();

    const incoming = readHeader(req.headers, CORRELATION_ID_HEADER);
    const correlationId =
      typeof incoming === "string" && VALID_CORRELATION_ID.test(incoming)
        ? incoming
        : generateCorrelationId();

    req.correlationId = correlationId;
    void res.header(CORRELATION_ID_HEADER, correlationId);
    req.somnusLog = this.baseLogger.withCorrelationId(correlationId);

    // The path only: a query string can carry an identifier (?deviceId=...).
    const path = req.url.split("?")[0];
    return next.handle().pipe(
      tap({
        next: () => req.somnusLog?.debug("request handled", { method: req.method, path }),
        error: () => req.somnusLog?.debug("request errored", { method: req.method, path }),
      }),
    );
  }
}

function readHeader(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}
