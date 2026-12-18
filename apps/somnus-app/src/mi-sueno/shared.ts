/**
 * What the sign-out half (`entry.ts`, in the main bundle) and the Mi Sueño
 * runtime (`runtime/`, never imported in production in B2) must agree on.
 *
 * Nothing here runs at module load: constants and one function only.
 */

/** The one IndexedDB database Mi Sueño keeps on a device (ADR 0036 §1). */
export const MI_SUENO_DB_NAME = "somnus-mi-sueno";

/** Bumped only with a migration of the stores below. */
export const MI_SUENO_DB_VERSION = 1;

/**
 * The stores. Keys hold only opaque ids, counters and local dates; every value
 * that carries data is sealed with the device key (ADR 0036 §3).
 *
 * - `meta`: the owner hash, the sequence counter, the registered flag and the
 *   cross-tab lease. Plain: none of them is health data.
 * - `keys`: the non-extractable AES-GCM key, as a CryptoKey.
 * - `secure`: sealed records, today only the device record.
 * - `outbox`: sealed sync items, keyed by their device sequence number.
 */
export const STORE = {
  meta: "meta",
  keys: "keys",
  secure: "secure",
  outbox: "outbox",
} as const;

/** `meta` key of the owner record: the SHA-256 of the signed-in user's id. */
export const OWNER_KEY = "owner";

/**
 * The owner record: a SHA-256 of the user id in lowercase hex, never the id
 * itself, so the device does not keep who it belongs to in the clear.
 */
export async function ownerHashOf(userId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(userId));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
