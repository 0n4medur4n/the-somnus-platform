/**
 * How one sync item is decided before any handler runs (ADR 0036 §2). Pure:
 * the inputs are the device's high-water mark and whether the key is known.
 *
 * - At or below the high-water mark: `replayed`, whatever the key. This also
 *   catches a replay whose key was already dropped.
 * - Beyond the next number: refused with SEQUENCE_GAP; the device must send the
 *   missing item first. Nothing advances.
 * - The next number with a known key: `replayed` (one effect only), and the
 *   number is consumed so the device can move on.
 * - The next number with a new key: apply.
 */
export type SequenceDecision =
  | { readonly action: "replay"; readonly consumesSeq: boolean }
  | { readonly action: "refuse-gap" }
  | { readonly action: "apply" };

export function decideBySequence(
  deviceSeq: number,
  highWater: number,
  keyKnown: boolean,
): SequenceDecision {
  if (deviceSeq <= highWater) return { action: "replay", consumesSeq: false };
  if (deviceSeq > highWater + 1) return { action: "refuse-gap" };
  if (keyKnown) return { action: "replay", consumesSeq: true };
  return { action: "apply" };
}

/** ADR 0036 §2: keys are kept for the last 1,000 items of each device. */
export const IDEMPOTENCY_KEYS_PER_DEVICE = 1000;

/** Keys of items numbered at or below this are dropped; 0 means none yet. */
export function keysDroppedThrough(highWater: number): number {
  return Math.max(0, highWater - IDEMPOTENCY_KEYS_PER_DEVICE);
}
