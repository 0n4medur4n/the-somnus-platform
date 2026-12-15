import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import { ErrorCode, SomnusError } from "@somnus/errors";
import type { FastifyRequest } from "fastify";
import { type PersonScope, personScope } from "../../domain/person-scope.js";

/**
 * The acting person, the way every private service receives it today: the edge
 * resolves the session and sends the Somnus user id in this header (identity's
 * CurrentActorId, the worker's DriveActor). The service trusts it because only
 * the edge may invoke it (ADR 0034 §2: run.invoker for the edge only). Without
 * a well-formed UUIDv7 there is nobody to act for: 401.
 */
export const ACTOR_ID_HEADER = "x-somnus-actor-id";

export const MiSuenoActor = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): PersonScope => {
    const req = ctx.switchToHttp().getRequest<FastifyRequest & { correlationId?: string }>();
    const raw = req.headers[ACTOR_ID_HEADER];
    const scope = personScope(Array.isArray(raw) ? raw[0] : raw);
    if (scope === null) {
      throw new SomnusError(ErrorCode.UNAUTHENTICATED, "Missing actor identity.", {
        correlationId: req.correlationId ?? "unknown",
      });
    }
    return scope;
  },
);
