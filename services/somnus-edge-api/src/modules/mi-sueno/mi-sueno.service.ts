import { Inject, Injectable } from "@nestjs/common";
import {
  type MiSuenoDeviceStatusRequest,
  type MiSuenoDeviceStatusResponse,
  MiSuenoDeviceStatusResponseSchema,
  type MiSuenoStateResponse,
  MiSuenoStateResponseSchema,
  type MiSuenoSyncRequest,
  type MiSuenoSyncResponse,
  MiSuenoSyncResponseSchema,
} from "@somnus/api-contracts";
import { type CloudRunClient, createCloudRunClient } from "@somnus/cloud-run-client";
import { ErrorCode, SomnusError } from "@somnus/errors";
import type { ZodType } from "zod";
import type { EdgeConfig } from "../../config/edge-config.js";
import { ACTOR_ID_HEADER } from "../../infrastructure/internal-clients/headers.js";
import { createInternalTokenProvider } from "../../infrastructure/internal-clients/token-provider.js";
import type { MiSuenoSettings } from "./mi-sueno.settings.js";

/** DI token for the wellness-service client; `null` while Mi Sueño is off. */
export const WELLNESS_CLIENT = Symbol("WELLNESS_CLIENT");

/** DI token for the explicit per-call timeout of a wellness call, in milliseconds. */
export const WELLNESS_TIMEOUT_MS = Symbol("WELLNESS_TIMEOUT_MS");

/**
 * The client for the private wellness service (ADR 0034 §2), built only when
 * Mi Sueño is on: an OIDC identity token for `WELLNESS_AUDIENCE`, minted by the
 * same helper as every other internal client, and the edge's internal timeout.
 * While Mi Sueño is off there is no client at all, so nothing can call it.
 */
export async function buildWellnessClient(
  settings: MiSuenoSettings,
  config: EdgeConfig,
): Promise<CloudRunClient | null> {
  if (!settings.enabled) return null;
  return createCloudRunClient({
    baseUrl: settings.baseUrl,
    tokenProvider: await createInternalTokenProvider(config, settings.audience),
    defaultTimeoutMs: config.INTERNAL_TIMEOUT_MS,
    serviceName: "somnus-edge-api",
  });
}

/**
 * Proxies the Mi Sueño routes to the wellness service. It adds no business
 * logic and stores nothing (ADR 0034 §2): the person is the one the gates
 * resolved from the session, sent as `x-somnus-actor-id`; the body is the one
 * the contracts schema already accepted; the answer is checked against the
 * contracts schema before it leaves.
 */
@Injectable()
export class MiSuenoProxyService {
  constructor(
    @Inject(WELLNESS_CLIENT) private readonly wellness: CloudRunClient | null,
    @Inject(WELLNESS_TIMEOUT_MS) private readonly timeoutMs: number,
  ) {}

  async state(
    actorId: string,
    deviceId: string,
    correlationId: string,
  ): Promise<MiSuenoStateResponse> {
    const client = this.client(correlationId);
    const body = await this.call(correlationId, () =>
      client.get("/internal/v1/mi-sueno/state", {
        correlationId,
        headers: { [ACTOR_ID_HEADER]: actorId },
        query: { deviceId },
        timeoutMs: this.timeoutMs,
      }),
    );
    return this.parse(MiSuenoStateResponseSchema, body, correlationId);
  }

  async sync(
    actorId: string,
    request: MiSuenoSyncRequest,
    correlationId: string,
  ): Promise<MiSuenoSyncResponse> {
    const client = this.client(correlationId);
    const body = await this.call(correlationId, () =>
      client.post("/internal/v1/mi-sueno/sync", {
        correlationId,
        headers: { [ACTOR_ID_HEADER]: actorId },
        body: request,
        timeoutMs: this.timeoutMs,
      }),
    );
    return this.parse(MiSuenoSyncResponseSchema, body, correlationId);
  }

  /**
   * The anonymous device check (ADR 0035 §6; the third exception to ADR 0034
   * §4, approved on PR 3). No person is named: there is no session, so no
   * `x-somnus-actor-id` is sent, and nothing of the client's headers is
   * forwarded. The answer is only `known` or `unknown`.
   */
  async deviceStatus(
    request: MiSuenoDeviceStatusRequest,
    correlationId: string,
  ): Promise<MiSuenoDeviceStatusResponse> {
    const client = this.client(correlationId);
    const body = await this.call(correlationId, () =>
      client.post("/internal/v1/mi-sueno/devices/status", {
        correlationId,
        body: request,
        timeoutMs: this.timeoutMs,
      }),
    );
    return this.parse(MiSuenoDeviceStatusResponseSchema, body, correlationId);
  }

  /** Behind the gates the client always exists; this fails closed if it ever does not. */
  private client(correlationId: string): CloudRunClient {
    if (this.wellness === null) throw notFound(correlationId);
    return this.wellness;
  }

  private async call(
    correlationId: string,
    request: () => Promise<{ body: unknown }>,
  ): Promise<unknown> {
    try {
      return (await request()).body;
    } catch (error) {
      throw toEdgeError(error, correlationId);
    }
  }

  private parse<T>(schema: ZodType<T>, body: unknown, correlationId: string): T {
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw unavailable(correlationId);
    return parsed.data;
  }
}

/**
 * What the person sees when the wellness service answers with an error
 * (owner decisions, 2026-12-15). Only the code travels: no message, detail or
 * status of the wellness service reaches the response.
 *
 * - 400: the request was invalid, as contracted.
 * - 404: not found, the same answer as a route that does not exist.
 * - 401: the edge failed to name the person, not the person's session, so it is
 *   never passed on (the app would sign the person out): unavailable.
 * - Anything else, a 5xx, a timeout or a network failure: unavailable (502).
 */
export function toEdgeError(error: unknown, correlationId: string): SomnusError {
  const upstreamStatus =
    error instanceof SomnusError ? (error.details["upstreamStatus"] as unknown) : undefined;
  if (upstreamStatus === 400) {
    return new SomnusError(ErrorCode.VALIDATION_FAILED, "Invalid Mi Sueño request.", {
      correlationId,
    });
  }
  if (upstreamStatus === 404) return notFound(correlationId);
  return unavailable(correlationId);
}

function notFound(correlationId: string): SomnusError {
  return new SomnusError(ErrorCode.NOT_FOUND, "Not found.", { correlationId });
}

function unavailable(correlationId: string): SomnusError {
  return new SomnusError(ErrorCode.UPSTREAM_UNAVAILABLE, "Mi Sueño is unavailable.", {
    correlationId,
  });
}
