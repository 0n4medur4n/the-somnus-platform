import {
  type CallHandler,
  type ExecutionContext,
  HttpException,
  Inject,
  Injectable,
  type NestInterceptor,
} from "@nestjs/common";
import { errorCodeToHttpStatus, SomnusError } from "@somnus/errors";
import type { Logger } from "@somnus/observability";
import type { FastifyReply } from "fastify";
import { type Observable, tap } from "rxjs";
import { MI_SUENO_LOGGER } from "./mi-sueno.settings.js";

/**
 * The one log line of a proxied Mi Sueño request: the route name, the status,
 * the latency and the request id (the correlation id the child logger
 * carries). Never the body, the query, the person, the device or anything the
 * wellness service said. Every write is the one sync route, so a diary entry
 * and any other write leave a line of exactly the same shape (ADR 0036 §2).
 */
@Injectable()
export class MiSuenoLogInterceptor implements NestInterceptor {
  constructor(@Inject(MI_SUENO_LOGGER) private readonly baseLogger: Logger) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<{ somnusLog?: Logger }>();
    const reply = http.getResponse<FastifyReply>();
    const route = `mi-sueno.${context.getHandler().name}`;
    const logger = req.somnusLog ?? this.baseLogger;
    const startedAt = Date.now();
    const line = (status: number) =>
      logger.info("mi-sueno request", { route, status, latencyMs: Date.now() - startedAt });

    return next.handle().pipe(
      tap({
        next: () => line(reply.statusCode),
        error: (error: unknown) => line(statusOf(error)),
      }),
    );
  }
}

/** The status the exception filter will send for this error. */
function statusOf(error: unknown): number {
  if (error instanceof SomnusError) return errorCodeToHttpStatus[error.code];
  if (error instanceof HttpException) return error.getStatus();
  return 500;
}
