import { UUIDv7 } from "@somnus/api-contracts";
import type { Pool } from "mysql2/promise";
import { expect } from "vitest";
import { ConsentService } from "../../src/modules/consent/consent.service.js";
import type { ConsentDb } from "../../src/modules/consent/db/consent-db.client.js";
import { runConsentMigrationsUp } from "../../src/modules/consent/db/migrate.js";
import { ConsentAuditRepository } from "../../src/modules/consent/db/repositories/consent-audit.repository.js";
import { ConsentReceiptsRepository } from "../../src/modules/consent/db/repositories/consent-receipts.repository.js";
import { ConsentWithdrawalsRepository } from "../../src/modules/consent/db/repositories/consent-withdrawals.repository.js";
import { LegalDocumentsRepository } from "../../src/modules/consent/db/repositories/legal-documents.repository.js";
import type { EventPublisher } from "../../src/modules/consent/events/event-publisher.js";
import {
  columnType,
  countRows,
  migrateConsentThrough,
  readConsentJournal,
  runConsentDownFile,
  tableNames,
} from "../integration/consent/consent-support.js";

/**
 * Check E of the manual TiDB scratch check: consent migration 0007
 * (wellness_data_processing) on an EMPTY consent database. Run on TiDB by
 * test/tidb-scratch/consent.scratch.test.ts (behind the scratch guard, on
 * somnus_consent_scratch) and on loopback MySQL by
 * test/integration/consent/tidb-scratch-consent.test.ts.
 *
 * 1. Migrations 0000 to 0006 only (Drizzle on a copy of the folder whose
 *    journal stops at 0006, the schema live today).
 * 2. The consent check the identity service really runs (ConsentService.check,
 *    whose query is ConsentReceiptsRepository.findLatestForPurpose) for
 *    wellness_data_processing, a value the 0006 ENUM lacks: an empty result,
 *    not an error. The edge relies on it for a 412 instead of a 500.
 * 3. 0007 up: the four purpose ENUMs have 7 values. Up again: a no-op.
 * 4. 0007 down with no row using the value: the ENUMs shrink back to 6.
 * 5. Up again, after removing Drizzle's journal row for 0007 (the down file
 *    does not remove it, so without that Drizzle would skip 0007).
 * 6. 0007 down while a receipt uses the value: refused with ER_DUP_ENTRY,
 *    the guard table __down_0007_guard still there (the refusal came from a
 *    guard), the four ENUMs still at 7 values, the purpose and the receipt
 *    rows still there. The guard's reason text is checked only when the
 *    message carries it: loopback MySQL shows it, TiDB Cloud shows the
 *    duplicate value as '?'. The database ends at 0007, up.
 *
 * `say` gets non-secret lines only. A database error leaves through the
 * caller's scratchStep, scrubbed.
 */

export const WELLNESS = "wellness_data_processing";
export const DOWN_0007 = "0007_wellness_data_processing_purpose.down.sql";
export const ENUM_COLUMNS = [
  ["consent_audit_events", "purpose_key"],
  ["consent_purposes", "key"],
  ["consent_receipts", "purpose_key"],
  ["legal_documents", "purpose_key"],
] as const;

const ENUM_0006 =
  "enum('terms_acceptance','privacy_policy_acknowledgement','health_data_processing','professional_sharing','marketing','research_participation')";
const ENUM_0007 = `${ENUM_0006.slice(0, -1)},'wellness_data_processing')`;

const NO_EVENTS: EventPublisher = {
  publish: async () => {
    throw new Error("the consent check publishes nothing");
  },
} as unknown as EventPublisher;

async function enums(pool: Pool): Promise<string[]> {
  const out: string[] = [];
  for (const [table, column] of ENUM_COLUMNS) out.push(await columnType(pool, table, column));
  return out;
}

const valuesOf = (type: string) => (type.match(/'[^']*'/g) ?? []).length;

/**
 * How the down ended: its error code, and the guard's reason when the message
 * carries it. Never the driver message: TiDB Cloud masks the value
 * ("Duplicate entry '?' for key ..."), loopback MySQL shows it.
 */
type Refusal = { code: string; reason: string | undefined };

async function refusalOf(run: Promise<unknown>): Promise<Refusal> {
  try {
    await run;
    return { code: "not refused", reason: undefined };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const code = (error as { code?: unknown }).code;
    return {
      code: typeof code === "string" ? code : "no code",
      reason: message.match(/a [a-z ]+ uses wellness_data_processing/)?.[0],
    };
  }
}

export async function checkConsent0007(
  pool: Pool,
  db: ConsentDb,
  say: (line: string) => void,
): Promise<void> {
  expect(await tableNames(pool), "the consent database is not empty").toEqual([]);
  const journal = await readConsentJournal();
  const at0007 = journal.entries.find((entry) => entry.idx === 7);
  expect(at0007?.tag).toBe("0007_wellness_data_processing_purpose");

  // 1. 0000 to 0006.
  await migrateConsentThrough(db, 6);
  expect(await countRows(pool, "__drizzle_migrations")).toBe(7);
  expect(await enums(pool)).toEqual(ENUM_COLUMNS.map(() => ENUM_0006));
  say("[consent] 0000 to 0006 applied; the four ENUMs have 6 values");

  // 2. The real consent check, for a value the ENUM does not have.
  const receipts = new ConsentReceiptsRepository(db);
  const service = new ConsentService(
    new LegalDocumentsRepository(db),
    receipts,
    new ConsentWithdrawalsRepository(db),
    new ConsentAuditRepository(db),
    NO_EVENTS,
  );
  const person = UUIDv7();
  expect(
    await receipts.findLatestForPurpose({ userId: person, purposeKey: WELLNESS as never }),
  ).toBeNull();
  expect(await service.check({ userId: person, purposeKey: WELLNESS as never })).toEqual({
    consented: false,
    withdrawn: false,
  });
  say("[consent] at 0006, check(wellness_data_processing): empty result, no error");

  // 3. Up, then up again.
  await runConsentMigrationsUp(db);
  expect(await countRows(pool, "__drizzle_migrations")).toBe(8);
  const up = await enums(pool);
  expect(up).toEqual(ENUM_COLUMNS.map(() => ENUM_0007));
  expect(up.map(valuesOf)).toEqual([7, 7, 7, 7]);
  await runConsentMigrationsUp(db);
  expect(await countRows(pool, "__drizzle_migrations")).toBe(8);
  say("[consent] 0007 up: the four ENUMs have 7 values; a second up is a no-op");

  // 4. Down with no row using the value: the ENUM shrinks.
  await runConsentDownFile(pool, DOWN_0007);
  expect(await enums(pool)).toEqual(ENUM_COLUMNS.map(() => ENUM_0006));
  expect(await countRows(pool, "consent_purposes", `\`key\` = '${WELLNESS}'`)).toBe(0);
  expect(await tableNames(pool)).not.toContain("__down_0007_guard");
  say("[consent] 0007 down with no row using the value: accepted, ENUMs back to 6 values");

  // 5. Up again. The down leaves Drizzle's row for 0007; without removing it, nothing is applied.
  await pool.query("DELETE FROM `__drizzle_migrations` WHERE created_at = ?", [at0007?.when]);
  await runConsentMigrationsUp(db);
  expect(await enums(pool)).toEqual(ENUM_COLUMNS.map(() => ENUM_0007));
  expect(await countRows(pool, "__drizzle_migrations")).toBe(8);
  say("[consent] 0007 up again (after removing its Drizzle journal row): 7 values");

  // 6. Down while a receipt uses the value: refused by the guard, nothing changes.
  // The effect is asserted, not the message: TiDB Cloud shows the duplicate
  // value as '?', so the reason text is checked only where the message has it.
  const receiptId = UUIDv7();
  await pool.query(
    "INSERT INTO consent_receipts (id, user_id, purpose_key, legal_document_version_id, source) VALUES (?, ?, 'wellness_data_processing', ?, 'scratch')",
    [receiptId, UUIDv7(), UUIDv7()],
  );
  try {
    const refusal = await refusalOf(runConsentDownFile(pool, DOWN_0007));
    expect(refusal.code, "the down must be refused by a duplicate key").toBe("ER_DUP_ENTRY");
    if (refusal.reason !== undefined) {
      expect(refusal.reason).toBe("a consent receipt uses wellness_data_processing");
    }
    // The guard table is dropped only after every guard passes: still there,
    // it proves the refusal came from a guard and not from another statement.
    expect(await tableNames(pool), "the guard table must remain").toContain("__down_0007_guard");
    const after = await enums(pool);
    expect(after, "the four ENUMs must be unchanged").toEqual(ENUM_COLUMNS.map(() => ENUM_0007));
    expect(after.map(valuesOf)).toEqual([7, 7, 7, 7]);
    expect(await countRows(pool, "consent_purposes", `\`key\` = '${WELLNESS}'`)).toBe(1);
    expect(await countRows(pool, "consent_receipts", `id = '${receiptId}'`)).toBe(1);
  } finally {
    await pool.query("DELETE FROM consent_receipts WHERE id = ?", [receiptId]);
    await pool.query("DROP TABLE IF EXISTS `__down_0007_guard`");
  }
  say(
    "[consent] 0007 down while a receipt uses the value: refused (ER_DUP_ENTRY, guard table), nothing changed",
  );
}
