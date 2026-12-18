import {
  type MiSuenoDeviceStatusRequest,
  type MiSuenoDeviceStatusResponse,
  MiSuenoDeviceStatusResponseSchema,
  type MiSuenoSyncRequest,
  type MiSuenoSyncResponse,
  MiSuenoSyncResponseSchema,
} from "@somnus/api-contracts";
import { ApiRequestError, api, type RequestOptions } from "../../lib/api.js";

/** The two calls the sync engine makes (ADR 0036 §2, ADR 0035 §6). */
export type MiSuenoTransport = {
  sync(request: MiSuenoSyncRequest, signal: AbortSignal): Promise<MiSuenoSyncResponse>;
  deviceStatus(
    request: MiSuenoDeviceStatusRequest,
    signal: AbortSignal,
  ): Promise<MiSuenoDeviceStatusResponse>;
};

export const MI_SUENO_SYNC_PATH = "/v1/mi-sueno/sync";
export const MI_SUENO_DEVICE_STATUS_PATH = "/v1/mi-sueno/device-status";

type Post = (path: string, body: unknown, options: RequestOptions) => Promise<unknown>;

/** A body that does not match the contract: treated like a failed call, never as an answer. */
export class MalformedResponse extends Error {
  constructor() {
    super("Mi Sueño response does not match the contract");
    this.name = "MalformedResponse";
  }
}

/**
 * The transport over the app's API client: same session cookie, same CSRF
 * token, plus the engine's abort signal. Answers are checked against the
 * contract before the engine sees them.
 */
export function createApiTransport(post: Post = api.post): MiSuenoTransport {
  return {
    async sync(request, signal) {
      const parsed = MiSuenoSyncResponseSchema.safeParse(
        await post(MI_SUENO_SYNC_PATH, request, { signal }),
      );
      if (!parsed.success) throw new MalformedResponse();
      return parsed.data;
    },
    async deviceStatus(request, signal) {
      const parsed = MiSuenoDeviceStatusResponseSchema.safeParse(
        await post(MI_SUENO_DEVICE_STATUS_PATH, request, { signal }),
      );
      if (!parsed.success) throw new MalformedResponse();
      return parsed.data;
    },
  };
}

/**
 * What a failed call means for the outbox (the edge gates of ADR 0034 §8, in
 * order: off, session, consent).
 *
 * - `off` (404): Mi Sueño is not on for this account. Stop; keep everything.
 * - `unauthenticated` (401): no session. Stop; the engine may ask whether the
 *   device itself is still known.
 * - `consent` (412): no consent for Mi Sueño. Stop; keep the outbox.
 * - `defect` (400, 403 and other 4xx): the request itself is wrong, so
 *   repeating it cannot help. Stop; keep the outbox.
 * - `transient`: everything else -- 408, 429, 5xx (the edge's 502 included),
 *   no network, our own timeout, a body that breaks the contract. Retry later
 *   with the same items; the service replays what it already has.
 */
export type FailureKind = "off" | "unauthenticated" | "consent" | "defect" | "transient";

export function classifyFailure(error: unknown): FailureKind {
  if (!(error instanceof ApiRequestError)) return "transient";
  const { status } = error;
  if (status === 404) return "off";
  if (status === 401) return "unauthenticated";
  if (status === 412) return "consent";
  if (status === 408 || status === 429 || status >= 500) return "transient";
  return "defect";
}
