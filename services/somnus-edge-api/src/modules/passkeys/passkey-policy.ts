import {
  classifySessionClient,
  EMAIL_LINK_AMR,
  presentedOrigin,
} from "../sessions/classify-session.js";
import type { SessionRecord } from "../sessions/session.service.js";

/** A first passkey is only enrolled from a console email-link sign-in under 10 minutes old. */
export const FIRST_PASSKEY_MAX_AGE_MS = 10 * 60 * 1000;
const AUTH_TIME_SKEW_MS = 10_000;

export const PASSKEY_BODY_LIMIT_BYTES = 16 * 1024;
export const PASSKEY_IP_LIMIT = 30;
export const PASSKEY_USER_LIMIT = 8;
export const PASSKEY_LIMIT_WINDOW_MS = 10 * 60 * 1000;

export const PASSKEY_FAILURE = "The request could not be completed.";

export function firstPasskeySessionAllowed(session: SessionRecord, now: Date): boolean {
  if (session.client !== "console") return false;
  if (session.amr?.length !== 1 || session.amr[0] !== EMAIL_LINK_AMR) return false;
  if (!session.authTime) return false;
  const age = now.getTime() - session.authTime.getTime();
  return age >= -AUTH_TIME_SKEW_MS && age < FIRST_PASSKEY_MAX_AGE_MS;
}

/**
 * Console behaviour is an Origin header that equals the configured console
 * origin. Anything else, including a missing header, is not a passkey sign-in.
 */
export function passkeySignInOriginAllowed(originHeader: unknown, consoleOrigin: string): boolean {
  return classifySessionClient(presentedOrigin(originHeader), consoleOrigin) === "console";
}

/**
 * The assertion, without any account the browser tried to name. The credential
 * inside the assertion is what identity binds to a user.
 */
export function assertionWithoutAccount(body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  const {
    userId: _userId,
    email: _email,
    firebaseUid: _firebaseUid,
    kind: _kind,
    authorization: _authorization,
    activated: _activated,
    ...rest
  } = body as Record<string, unknown>;
  return rest;
}

/** Discoverable options. A credential list would name an account. */
export function optionsWithoutAllowCredentials(options: unknown): Record<string, unknown> | null {
  if (!options || typeof options !== "object" || Array.isArray(options)) return null;
  const { allowCredentials: _allowCredentials, ...rest } = options as Record<string, unknown>;
  if (typeof rest["challenge"] !== "string" || rest["challenge"].length === 0) return null;
  return rest;
}

/** Drops anything that would name the account. The session is the only source of the user id. */
export function credentialWithoutAccount(body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  const {
    userId: _userId,
    kind: _kind,
    authorization: _authorization,
    ...rest
  } = body as Record<string, unknown>;
  return rest;
}

export class PasskeyRateLimit {
  private readonly hits = new Map<string, number[]>();

  allow(key: string, max: number, now: number): boolean {
    const recent = (this.hits.get(key) ?? []).filter((at) => now - at < PASSKEY_LIMIT_WINDOW_MS);
    if (recent.length >= max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    return true;
  }
}
