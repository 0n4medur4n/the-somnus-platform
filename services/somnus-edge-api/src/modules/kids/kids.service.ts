import { Inject, Injectable } from "@nestjs/common";
import {
  type KidsAnswerRequest,
  type KidsCreateRequest,
  type KidsDiaryEntry,
  type KidsDiaryState,
  KidsDiaryStateSchema,
  type KidsRewindRequest,
  type KidsState,
  KidsStateSchema,
  type SupportedLocale,
} from "@somnus/api-contracts";
import type { CloudRunClient } from "@somnus/cloud-run-client";
import { ErrorCode, SomnusError } from "@somnus/errors";
import { correlationOf } from "../../common/composition.util.js";
import { ACTOR_ID_HEADER } from "../../infrastructure/internal-clients/headers.js";
import { MORPHEO_CLIENT } from "../../infrastructure/internal-clients/internal-clients.module.js";
import { ActorResolver } from "../sessions/actor-resolver.service.js";
import type { SessionRecord } from "../sessions/session.service.js";

const KIDS = "/internal/v1/kids";
/** A free-text answer may wait on the model. The edge waits longer than that timeout. */
const ANSWER_TIMEOUT_MS = 25_000;

/**
 * Proxies the Kids interview. The edge does not choose a question or a priority.
 * A signed-in guardian's id is added here; the browser never names anyone.
 */
@Injectable()
export class KidsProxyService {
  constructor(
    @Inject(MORPHEO_CLIENT) private readonly morpheo: CloudRunClient,
    private readonly actorResolver: ActorResolver,
  ) {}

  create(
    session: SessionRecord | undefined,
    body: KidsCreateRequest,
    rawCorrelationId?: string,
  ): Promise<KidsState> {
    return this.forward("POST", `${KIDS}/sessions`, session, body.locale, rawCorrelationId, body);
  }

  get(
    session: SessionRecord | undefined,
    sessionId: string,
    locale: SupportedLocale,
    rawCorrelationId?: string,
  ): Promise<KidsState> {
    return this.forward("GET", this.path(sessionId), session, locale, rawCorrelationId);
  }

  answer(
    session: SessionRecord | undefined,
    sessionId: string,
    body: KidsAnswerRequest,
    locale: SupportedLocale,
    rawCorrelationId?: string,
  ): Promise<KidsState> {
    return this.forward(
      "POST",
      `${this.path(sessionId)}/answers`,
      session,
      locale,
      rawCorrelationId,
      body,
      {
        timeoutMs: ANSWER_TIMEOUT_MS,
      },
    );
  }

  back(
    session: SessionRecord | undefined,
    sessionId: string,
    locale: SupportedLocale,
    rawCorrelationId?: string,
  ): Promise<KidsState> {
    return this.forward("POST", `${this.path(sessionId)}/back`, session, locale, rawCorrelationId);
  }

  rewind(
    session: SessionRecord | undefined,
    sessionId: string,
    body: KidsRewindRequest,
    locale: SupportedLocale,
    rawCorrelationId?: string,
  ): Promise<KidsState> {
    return this.forward(
      "POST",
      `${this.path(sessionId)}/rewind`,
      session,
      locale,
      rawCorrelationId,
      body,
    );
  }

  async diary(
    session: SessionRecord | undefined,
    sessionId: string,
    rawCorrelationId?: string,
    body?: KidsDiaryEntry,
  ): Promise<KidsDiaryState> {
    const response = await this.request(
      body ? "POST" : "GET",
      `${this.path(sessionId)}/diary`,
      session,
      rawCorrelationId,
      body,
    );
    const parsed = KidsDiaryStateSchema.safeParse(response.body);
    if (!parsed.success) {
      throw new SomnusError(ErrorCode.INTERNAL, "Unexpected morpheo diary response.", {
        correlationId: response.correlationId,
      });
    }
    return parsed.data;
  }

  private path(sessionId: string): string {
    return `${KIDS}/sessions/${encodeURIComponent(sessionId)}`;
  }

  private async forward(
    method: "GET" | "POST",
    path: string,
    session: SessionRecord | undefined,
    locale: SupportedLocale,
    rawCorrelationId: string | undefined,
    body?: unknown,
    options: { timeoutMs?: number } = {},
  ): Promise<KidsState> {
    const url = `${path}?locale=${encodeURIComponent(locale)}`;
    const response = await this.request(method, url, session, rawCorrelationId, body, options);
    const parsed = KidsStateSchema.safeParse(response.body);
    if (!parsed.success) {
      throw new SomnusError(ErrorCode.INTERNAL, "Unexpected morpheo response.", {
        correlationId: response.correlationId,
      });
    }
    return parsed.data;
  }

  private async request(
    method: "GET" | "POST",
    url: string,
    session: SessionRecord | undefined,
    rawCorrelationId: string | undefined,
    body?: unknown,
    options: { timeoutMs?: number } = {},
  ) {
    const correlationId = correlationOf(rawCorrelationId);
    const actorId = await this.actorOf(session, correlationId);
    const headers: Record<string, string> = actorId ? { [ACTOR_ID_HEADER]: actorId } : {};
    const response =
      method === "GET"
        ? await this.morpheo.get(url, { correlationId, headers })
        : await this.morpheo.post(url, {
            correlationId,
            headers,
            body,
            skipRetry: true,
            ...options,
          });
    return { body: response.body, correlationId };
  }

  private async actorOf(
    session: SessionRecord | undefined,
    correlationId: string,
  ): Promise<string | undefined> {
    if (!session) return undefined;
    try {
      return await this.actorResolver.resolve(session, correlationId);
    } catch {
      return undefined;
    }
  }
}
