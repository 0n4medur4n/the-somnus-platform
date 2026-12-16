/**
 * One more step of account deletion, owned by another module of the edge
 * (today only Mi Sueño, ADR 0035 §6). The account-deletion flow calls it after
 * every other erasure and before the identity account, so a failure here stops
 * the deletion while the person can still try again.
 *
 * The step decides by itself whether it applies to the person; when it does
 * not, it returns without calling anything. This file is the only thing the
 * deletion flow knows about it, so `me` never imports the module that provides
 * it.
 */
export const ACCOUNT_ERASURE_STEP = Symbol("ACCOUNT_ERASURE_STEP");

export interface AccountErasureStep {
  /** Erases the person's data, or does nothing; throws to stop the deletion. */
  erase(actorId: string, correlationId: string): Promise<void>;
}
