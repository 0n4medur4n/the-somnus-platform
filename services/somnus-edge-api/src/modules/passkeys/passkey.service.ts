import { Inject, Injectable } from "@nestjs/common";
import {
  AdminContextResponseSchema,
  makeEvent,
  StaffInvitationPendingResponseSchema,
} from "@somnus/api-contracts";
import type { CloudRunClient } from "@somnus/cloud-run-client";
import { ErrorCode, SomnusError } from "@somnus/errors";
import { correlationOf, requireSession } from "../../common/composition.util.js";
import {
  EDGE_EVENT_PUBLISHER,
  type EventPublisher,
} from "../../infrastructure/events/event-publisher.js";
import { ACTOR_ID_HEADER } from "../../infrastructure/internal-clients/headers.js";
import { IDENTITY_CLIENT } from "../../infrastructure/internal-clients/internal-clients.module.js";
import { ActorResolver } from "../sessions/actor-resolver.service.js";
import type { SessionRecord } from "../sessions/session.service.js";
import {
  credentialWithoutAccount,
  firstPasskeySessionAllowed,
  PASSKEY_FAILURE,
  PASSKEY_IP_LIMIT,
  PASSKEY_USER_LIMIT,
  PasskeyRateLimit,
} from "./passkey-policy.js";

const AUDIT_TIMEOUT_MS = 2_000;

/**
 * First console passkey only. A second device is step-up and is not accepted.
 * Missing WebAuthn configuration, a bad session and a failed ceremony all
 * produce the same response. CONSOLE_REQUIRE_PASSKEY is not read.
 */
@Injectable()
export class PasskeyRegistrationService {
  private readonly limits = new PasskeyRateLimit();

  constructor(
    @Inject(IDENTITY_CLIENT) private readonly identity: CloudRunClient,
    @Inject(EDGE_EVENT_PUBLISHER) private readonly events: EventPublisher,
    private readonly actors: ActorResolver,
  ) {}

  async options(
    session: SessionRecord | undefined,
    ip: string,
    rawCorrelationId?: string,
    now = new Date(),
  ): Promise<unknown> {
    return this.forward(
      session,
      ip,
      rawCorrelationId,
      now,
      "/internal/v1/passkeys/registration/options",
      {},
    );
  }

  async verify(
    session: SessionRecord | undefined,
    body: unknown,
    ip: string,
    rawCorrelationId?: string,
    now = new Date(),
  ): Promise<void> {
    await this.forward(
      session,
      ip,
      rawCorrelationId,
      now,
      "/internal/v1/passkeys/registration",
      credentialWithoutAccount(body),
    );
  }

  private async forward(
    session: SessionRecord | undefined,
    ip: string,
    rawCorrelationId: string | undefined,
    now: Date,
    path: string,
    body: unknown,
  ): Promise<unknown> {
    const correlationId = correlationOf(rawCorrelationId);
    const active = requireSession(session, correlationId);
    if (
      !firstPasskeySessionAllowed(active, now) ||
      !this.limits.allow(`ip:${ip}`, PASSKEY_IP_LIMIT, now.getTime())
    ) {
      await this.audit(active.somnusUserId, correlationId, "enrollment");
      throw unavailable(correlationId);
    }
    let actorId: string;
    try {
      actorId = await this.actors.resolve(active, correlationId);
    } catch {
      await this.audit(null, correlationId, "enrollment");
      throw unavailable(correlationId);
    }
    if (!this.limits.allow(`user:${actorId}`, PASSKEY_USER_LIMIT, now.getTime())) {
      await this.audit(actorId, correlationId, "rate");
      throw unavailable(correlationId);
    }
    if (!(await this.mayEnroll(actorId, active, correlationId))) {
      await this.audit(actorId, correlationId, "enrollment");
      throw unavailable(correlationId);
    }
    try {
      const response = await this.identity.post(path, {
        correlationId,
        headers: { [ACTOR_ID_HEADER]: actorId },
        body,
      });
      const parsed = response.body as { ok?: unknown; options?: unknown };
      if (parsed?.ok !== true) throw unavailable(correlationId);
      return parsed.options;
    } catch (error) {
      if (error instanceof SomnusError && error.message === PASSKEY_FAILURE) throw error;
      await this.audit(actorId, correlationId, "unavailable");
      throw unavailable(correlationId);
    }
  }

  private async mayEnroll(
    actorId: string,
    session: SessionRecord,
    correlationId: string,
  ): Promise<boolean> {
    try {
      const context = await this.identity.post("/internal/v1/authorization/admin-context", {
        correlationId,
        body: { actorUserId: actorId },
      });
      const roles = AdminContextResponseSchema.safeParse(context.body);
      if (roles.success && roles.data.roleKeys.length > 0) return true;
      if (!session.email) return false;
      const pending = await this.identity.post("/internal/v1/staff-invitations/pending", {
        correlationId,
        body: { email: session.email },
      });
      const invitation = StaffInvitationPendingResponseSchema.safeParse(pending.body);
      return invitation.success && invitation.data.invitation !== null;
    } catch {
      return false;
    }
  }

  private async audit(userId: string | null, correlationId: string, reason: string): Promise<void> {
    const event = makeEvent({
      eventType: "auth.passkey.failed.v1",
      producer: "somnus-edge-api",
      correlationId: correlationId.slice(0, 64),
      subject: { type: "passkey", id: "registration" },
      ...(userId ? { actor: { type: "user" as const, id: userId } } : {}),
      data: { purpose: "registration", reason },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = this.events.publish(event).then(
      () => "ok" as const,
      () => "failed" as const,
    );
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), AUDIT_TIMEOUT_MS);
    });
    try {
      await Promise.race([work, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

function unavailable(correlationId: string): SomnusError {
  return new SomnusError(ErrorCode.VALIDATION_FAILED, PASSKEY_FAILURE, { correlationId });
}
