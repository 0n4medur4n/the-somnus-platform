import { z } from "zod";
import { UUIDv7Schema } from "../uuid.js";

/** The configured value that means "Mi Sueño is off for everyone". */
export const MI_SUENO_TEST_ACCOUNTS_OFF = "off";

/** Upper bound on the list: it holds test accounts only. */
export const MI_SUENO_TEST_ACCOUNTS_MAX = 100;

/**
 * The server-side switch of ADR 0034 §8: Mi Sueño is off for everyone except
 * the accounts on this list, checked separately by the edge and by the wellness
 * service. The value is configuration (never committed to the repository): a
 * comma-separated list of opaque user ids (UUIDv7), or `off`. Empty and `off`
 * both mean off for all.
 *
 * Only opaque ids are accepted (ADR 0034 test 11): an email or any other
 * identifier makes the whole value invalid, and an invalid value is treated as
 * off by its readers. Ids are compared in lowercase.
 */
export const MiSuenoTestAccountListSchema = z
  .string()
  .transform((raw) => {
    const value = raw.trim();
    if (value === "" || value === MI_SUENO_TEST_ACCOUNTS_OFF) return [];
    return value.split(",").map((entry) => entry.trim().toLowerCase());
  })
  .pipe(
    z
      .array(UUIDv7Schema)
      .max(MI_SUENO_TEST_ACCOUNTS_MAX)
      .refine((ids) => new Set(ids).size === ids.length, { message: "duplicate id" }),
  );
export type MiSuenoTestAccountList = z.output<typeof MiSuenoTestAccountListSchema>;
