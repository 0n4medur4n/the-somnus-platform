import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, it } from "vitest";
import {
  type ConsentDb,
  createConsentDb,
  createConsentPool,
} from "../../../src/modules/consent/db/consent-db.client.js";
import { loadConsentDbConfig } from "../../../src/modules/consent/db/consent-db.config.js";
import { runConsentMigrationsUp } from "../../../src/modules/consent/db/migrate.js";
import { assertDestructiveTargetAllowed } from "../../destructive-guard.js";
import { checkConsent0007 } from "../../tidb-scratch/consent-0007.check.js";
import { dropAllConsentTables } from "./consent-support.js";

/**
 * Check E of the manual TiDB scratch check, run on the loopback somnus_consent
 * to prove its logic in every CI run. The same function runs on TiDB behind
 * the scratch guard (test/tidb-scratch/consent.scratch.test.ts). Leaves
 * somnus_consent fully migrated, as global-setup left it.
 */
let pool: Pool;
let db: ConsentDb;

beforeAll(async () => {
  const config = loadConsentDbConfig(process.env);
  assertDestructiveTargetAllowed(config.CONSENT_DATABASE_URL, "consent");
  pool = createConsentPool(config);
  db = createConsentDb(pool);
  await dropAllConsentTables(pool);
});

afterAll(async () => {
  await dropAllConsentTables(pool);
  await runConsentMigrationsUp(db);
  await pool.end();
});

describe("the TiDB scratch check E, on loopback MySQL", () => {
  it("E. consent 0007: check at 0006 is empty, up, no-op, down accepted, down refused", async () => {
    await checkConsent0007(pool, db, () => undefined);
  });
});
