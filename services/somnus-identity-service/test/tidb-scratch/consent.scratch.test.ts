import mysql, { type Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// The one guard of the manual TiDB scratch check, shared with its wellness
// half: one set of rules, one set of tests (services/somnus-wellness-service/
// test/unit/tidb-scratch-guard.test.ts). Test code only.
import {
  assertScratchCluster,
  SCRATCH_OPT_IN_ENV,
  type ScratchTarget,
  scratchStep,
  scratchTarget,
} from "../../../somnus-wellness-service/test/tidb-scratch/scratch-guard.js";
import { type ConsentDb, createConsentDb } from "../../src/modules/consent/db/consent-db.client.js";
import { checkConsent0007 } from "./consent-0007.check.js";

/**
 * MANUAL TiDB compatibility check for Mi Sueño, consent half (E). Skipped
 * unless SOMNUS_TIDB_SCRATCH_CHECK=1; run with
 * `pnpm --filter @somnus/identity-service test:tidb-scratch`, only against an
 * EMPTY throwaway TiDB Cloud cluster (docs/runbooks/tidb-scratch-check.md).
 * The guard runs first. It creates somnus_consent_scratch, checks migration
 * 0007 on it, and drops it at the end, even on a failure.
 */

const enabled = process.env[SCRATCH_OPT_IN_ENV] === "1";
const say = (line: string) => process.stdout.write(`${line}\n`);

let target: ScratchTarget;
let admin: Pool;
let consent: Pool | undefined;
let db: ConsentDb;
let created = false;

describe.skipIf(!enabled)("TiDB scratch check: consent 0007 (E)", () => {
  beforeAll(async () => {
    target = scratchTarget(process.env);
    admin = mysql.createPool(target.connection());
    const query = async (sql: string) =>
      (await admin.query(sql))[0] as unknown as Array<Record<string, unknown>>;
    await scratchStep(async () => {
      await assertScratchCluster(query);
      await admin.query("CREATE DATABASE somnus_consent_scratch");
      created = true;
    });
    consent = mysql.createPool(target.connection("somnus_consent_scratch"));
    db = createConsentDb(consent);
  });

  afterAll(async () => {
    await consent?.end();
    if (created) await scratchStep(() => admin.query("DROP DATABASE somnus_consent_scratch"));
    await admin?.end();
    say(created ? "[cleanup] somnus_consent_scratch dropped" : "[cleanup] nothing was created");
  });

  it("E. consent 0007: check at 0006 is empty, up, no-op, down accepted, down refused", async () => {
    await scratchStep(async () => {
      const [rows] = await (consent as Pool).query(
        "SELECT @@character_set_database AS c, @@collation_database AS k",
      );
      const facts = (rows as unknown as Array<{ c: string; k: string }>)[0];
      say(`[fact] somnus_consent_scratch: ${facts?.c} / ${facts?.k}`);
      await checkConsent0007(consent as Pool, db, say);
    });
    expect(created).toBe(true);
  });
});
