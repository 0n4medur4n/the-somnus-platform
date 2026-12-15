import { z } from "zod";

/**
 * Build plan §13: "Never combine legal permissions into one checkbox."
 * Each of these is recorded, granted, and withdrawn independently.
 */
export const CONSENT_PURPOSE_KEYS = [
  "terms_acceptance",
  "privacy_policy_acknowledgement",
  "health_data_processing",
  "professional_sharing",
  "marketing",
  "research_participation",
  // Mi Sueño (ADR 0035 §2): its own purpose, separate from health_data_processing,
  // never required, never a shared checkbox. Appended last, as the database
  // ENUM appends it (consent migration 0007).
  "wellness_data_processing",
] as const;

export const ConsentPurposeKeySchema = z.enum(CONSENT_PURPOSE_KEYS);
export type ConsentPurposeKey = z.infer<typeof ConsentPurposeKeySchema>;

/** Purposes the platform cannot function without; every other purpose is an optional opt-in. */
export const REQUIRED_CONSENT_PURPOSE_KEYS: ReadonlySet<ConsentPurposeKey> = new Set([
  "terms_acceptance",
  "privacy_policy_acknowledgement",
  "health_data_processing",
]);

/**
 * The purposes the account's consent screens list: the status list
 * (`GET /v1/consents/current`) and the current legal documents. These are the
 * six that existed before Mi Sueño, unchanged. `wellness_data_processing` is
 * not listed here: Mi Sueño asks for it in its own flow and the edge checks it
 * per request through the consent check (ADR 0035 §2). Listing it would change
 * what every existing client receives, and an edge built before this key would
 * refuse the answer.
 */
export const ACCOUNT_CONSENT_PURPOSE_KEYS = [
  "terms_acceptance",
  "privacy_policy_acknowledgement",
  "health_data_processing",
  "professional_sharing",
  "marketing",
  "research_participation",
] as const satisfies ReadonlyArray<ConsentPurposeKey>;
