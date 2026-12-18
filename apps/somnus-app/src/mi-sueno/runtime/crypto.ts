/**
 * Sealing records at rest (ADR 0036 §3): AES-GCM with a 256-bit key the
 * browser generates as non-extractable, so no script can read the key bytes,
 * ours included. A fresh 96-bit IV for every write.
 *
 * The associated data binds a sealed value to where it lives: its store, its
 * record id and its owner. A value copied to another record, another store or
 * another person's vault fails to open instead of being read as theirs.
 */

/** Where a sealed value belongs. All three are bound into the ciphertext. */
export type SealContext = { store: string; id: string; owner: string };

/** What a store keeps for a sealed value: the IV and the ciphertext, nothing in the clear. */
export type Sealed = { iv: Uint8Array; ct: ArrayBuffer };

const IV_BYTES = 12;

/** A new device key: AES-GCM 256, non-extractable, encrypt and decrypt only. */
export function createVaultKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

function additionalData(context: SealContext): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`${context.store}\u0000${context.id}\u0000${context.owner}`);
}

/** Seal a JSON value. */
export async function seal(key: CryptoKey, context: SealContext, value: unknown): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const plain = new TextEncoder().encode(JSON.stringify(value));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: additionalData(context) },
    key,
    plain,
  );
  return { iv, ct };
}

/** Open a sealed value. Rejects when the key, the context or the bytes do not match. */
export async function unseal(
  key: CryptoKey,
  context: SealContext,
  sealed: Sealed,
): Promise<unknown> {
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: new Uint8Array(sealed.iv), additionalData: additionalData(context) },
    key,
    sealed.ct,
  );
  return JSON.parse(new TextDecoder().decode(plain)) as unknown;
}
