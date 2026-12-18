/**
 * The device identity of ADR 0035 §6: a random id and a random secret, made
 * once per vault. The service keeps only a hash of the secret and learns the
 * device on its first sync (trust on first use).
 */

const SECRET_BYTES = 32;

/** A UUIDv4 in lowercase, the only spelling the contract accepts. */
export function newDeviceId(): string {
  return crypto.randomUUID().toLowerCase();
}

/** 32 random bytes in base64url without padding: always 43 characters. */
export function newDeviceSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(SECRET_BYTES));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A fresh idempotency key for an outbox item. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID().toLowerCase();
}
