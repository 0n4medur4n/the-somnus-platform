import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadWellnessConfig } from "../../src/config/wellness.config.js";
import { runWellnessMigrationsDown } from "../../src/infrastructure/db/migrate.js";
import { createWellnessPool } from "../../src/infrastructure/db/wellness-db.client.js";
import { assertWellnessDestructiveTarget } from "../destructive-guard.js";
import {
  checkBinaryKeys,
  checkConcurrency,
  checkReadiness,
  checkWellnessMigrations,
  PARALLEL,
} from "../tidb-scratch/wellness-checks.js";

/**
 * The checks B, C, D and F of the manual TiDB scratch check, run here on the
 * loopback MySQL 8.4 to prove their logic in every CI run. The same functions
 * run on TiDB behind the scratch guard (test/tidb-scratch/wellness.scratch.test.ts).
 *
 * Differences from the TiDB run: here NODE_ENV is test and TLS is off (the
 * container's certificate is self-signed), and A (VERSION, @@tidb_txn_mode) is
 * not checked: it exists on TiDB only.
 */
const config = loadWellnessConfig(process.env);
let pool: Pool;

beforeAll(async () => {
  assertWellnessDestructiveTarget(config.WELLNESS_DATABASE_URL);
  pool = createWellnessPool({ ...config, WELLNESS_DB_POOL_SIZE: PARALLEL });
  await runWellnessMigrationsDown(pool);
});

afterAll(async () => {
  await pool.end();
});

describe("the TiDB scratch checks, on loopback MySQL", () => {
  it("B. the migrate command applies every migration, then a no-op", async () => {
    const lines = await checkWellnessMigrations(process.env);
    expect(lines.join("\n")).not.toContain(config.WELLNESS_DATABASE_URL);
  });

  it("C. utf8mb4_bin keys behave the same", async () => {
    await checkBinaryKeys(pool);
  });

  it("D. parallel syncs: no error, no gap, one effect per key; erase twice", async () => {
    expect((await checkConcurrency(pool)).errors).toEqual([]);
  });

  it("F. the readiness query answers", async () => {
    await checkReadiness(pool);
  });
});
