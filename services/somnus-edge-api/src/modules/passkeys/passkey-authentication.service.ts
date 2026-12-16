import { Inject, Injectable } from "@nestjs/common";
import { makeEvent, UserResolveResponseSchema } from "@somnus/api-contracts";
import type { CloudRunClient } from "@somnus/cloud-run-client";
import { ErrorCode, SomnusError } from "@somnus/errors";
import { correlationOf } from "../../common/composition.util.js";
import { type EdgeConfig, loadEdgeConfig } from "../../config/edge-config.js";
import {
  EDGE_EVENT_PUBLISHER,
  type EventPublisher,
} from "../../infrastructure/events/event-publisher.js";
import { IDENTITY_CLIENT } from "../../infrastructure/internal-clients/internal-clients.module.js";
import { PASSKEY_AMR } from "../sessions/classify-session.js";
import { type SessionRecord, SessionService } from "../sessions/session.service.js";
import {
  assertionWithoutAccount,
  optionsWithoutAllowCredentials,
  PASSKEY_FAILURE,
  PASSKEY_IP_LIMIT,
  PasskeyRateLimit,
  passkeySignInOriginAllowed,
} from "./passkey-policy.js";

const AUDIT_TIMEOUT_MS = 2_000;

type ProvenAccount = {
  userId: string;
  firebaseUid: string;
  credentialId: string;
  activated: boolean;
};

/**
 * Passkey sign-in. There is no session yet, and no Firebase ID token.
 * Identity confirms the assertion. This service writes the console session
 * and nothing else. CONSOLE_REQUIRE_PASSKEY is not read. A failure creates
 * no session.
 */
@Injectable()
export class PasskeyAuthenticationService {
  private readonly limits = new PasskeyRateLimit();
  private readonly config: EdgeConfig = loadEdgeConfig(process.env);

  constructor(
    @Inject(IDENTITY_CLIENT) private readonly identity: CloudRunClient,
    @Inject(EDGE_EVENT_PUBLISHER) private readonly events: EventPublisher,
    private readonly sessions: SessionService,
  ) {}

  async options(
    origin: unknown,
    ip: string,
    rawCorrelationId?: string,
    now = new Date(),
  ): Promise<Record<string, unknown>> {
    const correlationId = correlationOf(rawCorrelationId);
    if (!this.limits.allow(`ip:${ip}`, PASSKEY_IP_LIMIT, now.getTime())) {
      await this.audit(null, correlationId, "rate");
      throw unavailable(correlationId);
    }
    if (!passkeySignInOriginAllowed(origin, this.config.CONSOLE_ORIGIN)) {
      await this.audit(null, correlationId, "origin");
      throw unavailable(correlationId);
    }
    try {
      const response = await this.identity.post("/internal/v1/passkeys/authentication/options", {
        correlationId,
        body: {},
      });
      const body = response.body as { ok?: unknown; options?: unknown };
      const options = body?.ok === true ? optionsWithoutAllowCredentials(body.options) : null;
      if (!options) throw unavailable(correlationId);
      return options;
    } catch (error) {
      if (error instanceof SomnusError && error.message === PASSKEY_FAILURE) throw error;
      await this.audit(null, correlationId, "unavailable");
      throw unavailable(correlationId);
    }
  }

  async authenticate(
    origin: unknown,
    body: unknown,
    ip: string,
    rawCorrelationId?: string,
    now = new Date(),
  ): Promise<SessionRecord> {
    const correlationId = correlationOf(rawCorrelationId);
    if (!this.limits.allow(`ip:${ip}`, PASSKEY_IP_LIMIT, now.getTime())) {
      await this.audit(null, correlationId, "rate");
      throw unavailable(correlationId);
    }
    if (!passkeySignInOriginAllowed(origin, this.config.CONSOLE_ORIGIN)) {
      await this.audit(null, correlationId, "origin");
      throw unavailable(correlationId);
    }
    let proven: ProvenAccount;
    try {
      const response = await this.identity.post("/internal/v1/passkeys/authentication", {
        correlationId,
        body: assertionWithoutAccount(body),
      });
      const parsed = provenAccount(response.body);
      if (!parsed) throw unavailable(correlationId);
      proven = parsed;
    } catch (error) {
      if (error instanceof SomnusError && error.message === PASSKEY_FAILURE) throw error;
      await this.audit(null, correlationId, "unavailable");
      throw unavailable(correlationId);
    }
    const email = await this.accountEmail(proven, correlationId);
    if (!email) {
      await this.audit(proven.userId, correlationId, "account");
      throw unavailable(correlationId);
    }
    let session: SessionRecord;
    try {
      session = await this.sessions.create({
        firebaseUid: proven.firebaseUid,
        email,
        ttlSeconds: this.config.SESSION_TTL_SECONDS,
        now,
        client: "console",
        amr: [PASSKEY_AMR],
        authTime: now,
        stepUpAt: null,
        passkeyCredentialId: proven.credentialId,
        correlationId,
      });
    } catch {
      await this.audit(proven.userId, correlationId, "unavailable");
      throw unavailable(correlationId);
    }
    try {
      await this.sessions.setSomnusUserId(session.sessionId, proven.userId);
    } catch {
      await this.sessions.revoke(session.sessionId).catch(() => undefined);
      await this.audit(proven.userId, correlationId, "unavailable");
      throw unavailable(correlationId);
    }
    session.somnusUserId = proven.userId;
    return session;
  }

  /**
   * The address is the one identity stored for this Firebase uid. The browser
   * does not send it. A user id that does not match the assertion, or an
   * account that is no longer active, yields no address and therefore no session.
   */
  private async accountEmail(proven: ProvenAccount, correlationId: string): Promise<string | null> {
    try {
      const response = await this.identity.post("/internal/v1/users/resolve", {
        correlationId,
        body: { providerUserId: proven.firebaseUid },
      });
      const parsed = UserResolveResponseSchema.safeParse(response.body);
      if (!parsed.success) return null;
      if (parsed.data.userId !== proven.userId) return null;
      if (parsed.data.status !== "active") return null;
      return parsed.data.email;
    } catch {
      return null;
    }
  }

  private async audit(userId: string | null, correlationId: string, reason: string): Promise<void> {
    const event = makeEvent({
      eventType: "auth.passkey.failed.v1",
      producer: "somnus-edge-api",
      correlationId: correlationId.slice(0, 64),
      subject: { type: "passkey", id: "authentication" },
      ...(userId ? { actor: { type: "user" as const, id: userId } } : {}),
      data: { purpose: "authentication", reason },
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

function provenAccount(body: unknown): ProvenAccount | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const value = body as Record<string, unknown>;
  if (value["ok"] !== true) return null;
  const userId = value["userId"];
  const firebaseUid = value["firebaseUid"];
  const credentialId = value["credentialId"];
  const activated = value["activated"];
  if (typeof userId !== "string" || userId.length === 0) return null;
  if (typeof firebaseUid !== "string" || firebaseUid.length === 0) return null;
  if (typeof credentialId !== "string" || credentialId.length === 0) return null;
  if (typeof activated !== "boolean") return null;
  return { userId, firebaseUid, credentialId, activated };
}

function unavailable(correlationId: string): SomnusError {
  return new SomnusError(ErrorCode.VALIDATION_FAILED, PASSKEY_FAILURE, { correlationId });
}
