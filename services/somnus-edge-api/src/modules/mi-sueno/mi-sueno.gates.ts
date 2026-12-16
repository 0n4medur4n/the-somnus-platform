import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Inject,
  Injectable,
} from "@nestjs/common";
import { ConsentCheckResponseSchema } from "@somnus/api-contracts";
import type { CloudRunClient } from "@somnus/cloud-run-client";
import { ErrorCode, SomnusError } from "@somnus/errors";
import type { Logger } from "@somnus/observability";
import { correlationOf, requireSession } from "../../common/composition.util.js";
import { IDENTITY_CLIENT } from "../../infrastructure/internal-clients/internal-clients.module.js";
import { ActorResolver } from "../sessions/actor-resolver.service.js";
import type { RequestWithSession } from "../sessions/current-session.decorator.js";
import {
  isCanonicalUserId,
  MI_SUENO_LOGGER,
  MI_SUENO_SETTINGS,
  type MiSuenoSettings,
} from "./mi-sueno.settings.js";

/**
 * The one line written when the session's Somnus user id is not a lowercase
 * UUIDv7 (the person gets the same 404 as an unlisted account). It names no id
 * and no person: it only tells whoever reads the logs why a tester who is on
 * the list can still get 404.
 */
export const NON_CANONICAL_ACTOR_LOG =
  "mi-sueno: the session's user id is not a lowercase UUIDv7; answered 404";

/** The consent purpose every Mi Sueño request needs (ADR 0035 §2). */
export const WELLNESS_PURPOSE_KEY = "wellness_data_processing";

/** The request as the gates leave it: the person resolved from the session, never from a header. */
export type MiSuenoRequest = RequestWithSession & {
  correlationId?: string;
  miSuenoActorId?: string;
};

/**
 * The same answer as a route that does not exist. The exception filter writes
 * only the code, the code's public message and the request's correlation id,
 * so nothing here can tell a caller that Mi Sueño exists.
 */
function notFound(correlationId: string): SomnusError {
  return new SomnusError(ErrorCode.NOT_FOUND, "Not found.", { correlationId });
}

/**
 * Gate 0: while Mi Sueño is off (no URL, no audience or no listed account),
 * every route is a 404 before anything else runs, signed in or not: exactly
 * what the edge answered before this module existed.
 */
@Injectable()
export class MiSuenoEnabledGuard implements CanActivate {
  constructor(@Inject(MI_SUENO_SETTINGS) private readonly settings: MiSuenoSettings) {}

  canActivate(context: ExecutionContext): boolean {
    if (this.settings.enabled) return true;
    const req = context.switchToHttp().getRequest<MiSuenoRequest>();
    throw notFound(correlationOf(req.correlationId));
  }
}

/**
 * Gates 2 and 3, after `SessionGuard` (gate 1, authentication):
 *
 * 2. The test-account list (ADR 0034 §8). The person is the Somnus user id the
 *    session resolves to through identity, and only that: a client-sent
 *    `x-somnus-actor-id` is never read. An id that is not a lowercase UUIDv7,
 *    or that is not listed, gets 404 and the wellness service is never called.
 *    Only the first case writes a log line (`NON_CANONICAL_ACTOR_LOG`, no
 *    value): identity issues lowercase UUIDv7 ids only, so it means a fault,
 *    while an unlisted account is the normal case for everyone else.
 * 3. Consent (ADR 0035 §2): identity's existing check for
 *    `wellness_data_processing`, on every request, so a withdrawal fails the
 *    next request at once. Without it: 412 `CONSENT_REQUIRED`, the code the
 *    platform already uses for a missing consent (owner decision, 2026-12-15).
 *
 * The resolved id is left on the request for the controller.
 */
@Injectable()
export class MiSuenoAccessGuard implements CanActivate {
  constructor(
    @Inject(MI_SUENO_SETTINGS) private readonly settings: MiSuenoSettings,
    @Inject(IDENTITY_CLIENT) private readonly identity: CloudRunClient,
    private readonly actorResolver: ActorResolver,
    @Inject(MI_SUENO_LOGGER) private readonly logger: Logger,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<MiSuenoRequest>();
    const correlationId = correlationOf(req.correlationId);
    if (!this.settings.enabled) throw notFound(correlationId);

    const session = requireSession(req.session, correlationId);
    const actorId = await this.actorResolver.resolve(session, correlationId);
    if (!isCanonicalUserId(actorId)) {
      this.logger.error(NON_CANONICAL_ACTOR_LOG);
      throw notFound(correlationId);
    }
    if (!this.settings.listed.has(actorId)) throw notFound(correlationId);

    const response = await this.identity.post("/internal/v1/consents/check", {
      correlationId,
      body: { userId: actorId, purposeKey: WELLNESS_PURPOSE_KEY },
    });
    const consent = ConsentCheckResponseSchema.safeParse(response.body);
    if (!consent.success) {
      throw new SomnusError(ErrorCode.INTERNAL, "Unexpected identity response.", {
        correlationId,
      });
    }
    if (!consent.data.consented) {
      throw new SomnusError(ErrorCode.CONSENT_REQUIRED, "Mi Sueño consent is required.", {
        correlationId,
      });
    }

    req.miSuenoActorId = actorId;
    return true;
  }
}

/** The person the gates resolved. Behind the gates it is always set; this fails closed if not. */
export const MiSuenoActorId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const req = ctx.switchToHttp().getRequest<MiSuenoRequest>();
    if (req.miSuenoActorId === undefined) {
      throw new SomnusError(ErrorCode.UNAUTHENTICATED, "Authentication is required.", {
        correlationId: correlationOf(req.correlationId),
      });
    }
    return req.miSuenoActorId;
  },
);
