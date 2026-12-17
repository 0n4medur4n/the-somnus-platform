import mysql, { type Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assertScratchCluster,
  SCRATCH_OPT_IN_ENV,
  type ScratchTarget,
  scratchStep,
  scratchTarget,
} from "./scratch-guard.js";
import {
  checkBinaryKeys,
  checkConcurrency,
  checkReadiness,
  checkWellnessMigrations,
  factLines,
  PARALLEL,
  readFacts,
} from "./wellness-checks.js";

/**
 * MANUAL TiDB compatibility check for Mi Sueño, wellness half (A, B, C, D, F).
 * Never part of the normal suites: run only with
 * `pnpm --filter @somnus/wellness-service test:tidb-scratch`, only with
 * SOMNUS_TIDB_SCRATCH_CHECK=1, and only against an EMPTY throwaway TiDB Cloud
 * cluster (docs/runbooks/tidb-scratch-check.md). The guard (scratch-guard.ts)
 * runs first and refuses anything else.
 *
 * It creates somnus_wellness, checks it, and drops it at the end, even on a
 * failure. Output: one line per check, plus non-secret facts.
 */

const enabled = process.env[SCRATCH_OPT_IN_ENV] === "1";
const say = (line: string) => process.stdout.write(`${line}\n`);

let target: ScratchTarget;
let admin: Pool;
let wellness: Pool | undefined;
let created = false;

describe.skipIf(!enabled)("TiDB scratch check: wellness (A B C D F)", () => {
  beforeAll(async () => {
    target = scratchTarget(process.env);
    admin = mysql.createPool(target.connection());
    const query = async (sql: string) =>
      (await admin.query(sql))[0] as unknown as Array<Record<string, unknown>>;
    await scratchStep(async () => {
      await assertScratchCluster(query);
      await admin.query(
        "CREATE DATABASE somnus_wellness CHARACTER SET utf8mb4 COLLATE utf8mb4_bin",
      );
      created = true;
    });
    wellness = mysql.createPool(target.connection("somnus_wellness", PARALLEL + 2));
  });

  afterAll(async () => {
    await wellness?.end();
    if (created) await scratchStep(() => admin.query("DROP DATABASE somnus_wellness"));
    await admin?.end();
    say(created ? "[cleanup] somnus_wellness dropped" : "[cleanup] nothing was created");
  });

  it("A. facts: TiDB, pessimistic transactions, utf8mb4", async () => {
    const facts = await scratchStep(() => readFacts(wellness as Pool));
    for (const line of factLines(facts)) say(line);
    expect(facts.version).toContain("TiDB");
    expect(facts.txnMode).toBe("pessimistic");
    expect(facts.characterSet).toBe("utf8mb4");
  });

  it("B. node dist/migrate.js code: applies every migration, then a no-op", async () => {
    const lines = await scratchStep(() =>
      checkWellnessMigrations({
        NODE_ENV: "production",
        WELLNESS_DB_SSL: "true",
        WELLNESS_DATABASE_URL: target.url("somnus_wellness"),
      }),
    );
    for (const line of lines) say(line);
  });

  it("C. utf8mb4_bin keys: case-distinct ids are two rows, an exact repeat is 1062", async () => {
    await scratchStep(() => checkBinaryKeys(wellness as Pool));
  });

  it(`D. ${PARALLEL} parallel syncs per person and per key: no conflict, no gap, one effect`, async () => {
    const result = await scratchStep(() => checkConcurrency(wellness as Pool));
    say(`[fact] parallel transactions: ${PARALLEL} + ${PARALLEL}, errors: ${result.errors.length}`);
  });

  it("F. readiness: the probe's query answers", async () => {
    await scratchStep(() => checkReadiness(wellness as Pool));
  });
});
