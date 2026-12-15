import { createHash, timingSafeEqual } from "node:crypto";

/**
 * The device secret of ADR 0035 §6. ADR 0036 does not say how it is stored or
 * checked; the choice made here (reported to the owner):
 *
 * - Stored only as SHA-256, hex. The secret is 32 random bytes from the device
 *   (43 base64url characters, MiSuenoDeviceSecretSchema), so a fast hash
 *   without a salt cannot be reversed by guessing; a password hash would add
 *   cost and nothing else.
 * - Compared in constant time on the digests (crypto.timingSafeEqual).
 */
export const DEVICE_SECRET_HASH_HEX_LENGTH = 64;

export function hashDeviceSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

/** Constant-time check of a presented secret against a stored hash. */
export function deviceSecretMatches(secret: string, storedHash: string): boolean {
  const presented = createHash("sha256").update(secret, "utf8").digest();
  const stored = Buffer.from(storedHash, "hex");
  if (stored.length !== presented.length) {
    // Still spend a comparison, so a malformed stored hash costs the same.
    timingSafeEqual(presented, presented);
    return false;
  }
  return timingSafeEqual(presented, stored);
}
