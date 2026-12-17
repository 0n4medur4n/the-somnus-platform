import { Inject, Injectable } from "@nestjs/common";
import { MiSuenoEraseResponseSchema } from "@somnus/api-contracts";
import type { CloudRunClient } from "@somnus/cloud-run-client";
import { ErrorCode, SomnusError } from "@somnus/errors";
import type { Logger } from "@somnus/observability";
import type { AccountErasureStep } from "../../common/account-erasure.js";
import { ACTOR_ID_HEADER } from "../../infrastructure/internal-clients/headers.js";
import { WELLNESS_CLIENT, WELLNESS_TIMEOUT_MS } from "./mi-sueno.service.js";
import {
  isCanonicalUserId,
  MI_SUENO_LOGGER,
  MI_SUENO_SETTINGS,
  type MiSuenoSettings,
} from "./mi-sueno.settings.js";

/**
 * The one line written when account deletion meets a session whose Somnus user
 * id is not a lowercase UUIDv7. It names no id and no person.
 */
export const NON_CANONICAL_ERASE_LOG =
  "mi-sueno: the session's user id is not a lowercase UUIDv7; Mi Sueño erase skipped";

/**
 * Mi Sueño's step in account deletion (ADR 0035 §6). The wellness service
 * erases every Mi Sueño row of the person in one transaction; a second call is
 * a no-op.
 *
 * It applies only to the accounts on the test list, with the same list and the
 * same id check as the Mi Sueño routes (owner decision C12). For everyone else,
 * and whenever Mi Sueño is off, it returns without calling anything, so their
 * deletion is exactly what it was before. It checks no consent: erasing is not
 * processing, and a person who withdrew or never gave the consent still has
 * everything erased (owner decision, 2026-12-16).
 *
 * Any failure (a 401, a 400 or 404 that should never happen, a 5xx, a timeout,
 * an answer outside the contract) is 502 `UPSTREAM_UNAVAILABLE` with nothing of
 * wellness in it, and the deletion stops before the identity account, so the
 * person can try again. The call keeps the client's usual retries: the erase is
 * idempotent.
 */
@Injectable()
export class MiSuenoAccountErasure implements AccountErasureStep {
  constructor(
    @Inject(MI_SUENO_SETTINGS) private readonly settings: MiSuenoSettings,
    @Inject(WELLNESS_CLIENT) private readonly wellness: CloudRunClient | null,
    @Inject(WELLNESS_TIMEOUT_MS) private readonly timeoutMs: number,
    @Inject(MI_SUENO_LOGGER) private readonly logger: Logger,
  ) {}

  async erase(actorId: string, correlationId: string): Promise<void> {
    if (!this.settings.enabled || this.wellness === null) return;
    if (!isCanonicalUserId(actorId)) {
      this.logger.error(NON_CANONICAL_ERASE_LOG);
      return;
    }
    if (!this.settings.listed.has(actorId)) return;

    const startedAt = Date.now();
    const line = (status: number) =>
      this.logger.withCorrelationId(correlationId).info("mi-sueno request", {
        route: "mi-sueno.erase",
        status,
        latencyMs: Date.now() - startedAt,
      });

    let erased = false;
    try {
      const response = await this.wellness.post("/internal/v1/mi-sueno/erase", {
        correlationId,
        headers: { [ACTOR_ID_HEADER]: actorId },
        timeoutMs: this.timeoutMs,
      });
      erased = MiSuenoEraseResponseSchema.safeParse(response.body).success;
    } catch {
      erased = false;
    }
    if (!erased) {
      line(502);
      throw new SomnusError(ErrorCode.UPSTREAM_UNAVAILABLE, "Mi Sueño erase failed.", {
        correlationId,
      });
    }
    line(200);
  }
}
