import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadWellnessConfig } from "../../src/config/wellness.config.js";
import {
  DRIZZLE_MIGRATIONS_TABLE,
  runWellnessMigrationsDown,
} from "../../src/infrastructure/db/migrate.js";
import {
  type MigrateCommandDeps,
  runWellnessMigrateCommand,
} from "../../src/infrastructure/db/migrate-command.js";
import { createWellnessPool } from "../../src/infrastructure/db/wellness-db.client.js";
import { assertWellnessDestructiveTarget } from "../destructive-guard.js";

/**
 * The migration job (`node dist/migrate.js`) against the loopback MySQL 8.4,
 * never a real database: the destructive guard runs first. It starts from an
 * empty somnus_wellness, applies, re-applies as a no-op, and leaves the schema
 * migrated for the files that follow.
 */

const MIGRATED = [DRIZZLE_MIGRATIONS_TABLE, "devices", "idempotency_records", "person_sequences"];
const config = loadWellnessConfig(process.env);
const url = new URL(config.WELLNESS_DATABASE_URL);
let pool: Pool;

async function tables(): Promise<string[]> {
  const [rows] = await pool.query(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name",
  );
  return (rows as unknown as Array<{ name: string }>).map((row) => row.name);
}

async function run(env: NodeJS.ProcessEnv): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const deps: MigrateCommandDeps = {
    out: (line) => lines.push(line),
    err: (line) => lines.push(line),
    createPool: createWellnessPool,
  };
  return { code: await runWellnessMigrateCommand(env, deps), lines };
}

/** No part of the connection string, in any line. */
function expectNoSecret(lines: string[], password: string): void {
  const all = lines.join("\n");
  for (const forbidden of [
    config.WELLNESS_DATABASE_URL,
    password,
    `${url.username}:`,
    "@",
    url.host,
  ]) {
    expect(all, `the output contains ${forbidden}`).not.toContain(forbidden);
  }
}

beforeAll(async () => {
  assertWellnessDestructiveTarget(config.WELLNESS_DATABASE_URL);
  pool = createWellnessPool(config);
  await runWellnessMigrationsDown(pool);
});

afterAll(async () => {
  await pool.end();
});

describe("node dist/migrate.js against loopback MySQL", () => {
  it("starts from an empty database", async () => {
    expect(await tables()).toEqual([]);
  });

  it("applies every migration, names each one, and prints no secret", async () => {
    const result = await run(process.env);
    expect(result.code).toBe(0);
    expect(result.lines).toEqual([
      "[migrate] somnus_wellness: 2 migrations in the image, 0 already applied",
      "[migrate] applied 0000_init",
      "[migrate] applied 0001_sync_core",
      "[migrate] done: 2 applied now, 2 of 2 applied",
    ]);
    expect(await tables()).toEqual(MIGRATED);
    expectNoSecret(result.lines, decodeURIComponent(url.password));
  });

  it("re-running is a no-op", async () => {
    const result = await run(process.env);
    expect(result.code).toBe(0);
    expect(result.lines).toEqual([
      "[migrate] somnus_wellness: 2 migrations in the image, 2 already applied",
      "[migrate] nothing to apply; 2 of 2 applied",
    ]);
    expect(await tables()).toEqual(MIGRATED);
    const [rows] = await pool.query(`SELECT COUNT(*) AS n FROM \`${DRIZZLE_MIGRATIONS_TABLE}\``);
    expect(Number((rows as unknown as Array<{ n: number }>)[0]?.n)).toBe(2);
  });

  it("a wrong password exits non-zero and prints the driver code, not the user", async () => {
    const wrong = new URL(config.WELLNESS_DATABASE_URL);
    wrong.password = "wrong-pw-5d0c";
    const result = await run({ ...process.env, WELLNESS_DATABASE_URL: wrong.toString() });
    expect(result.code).toBe(1);
    expect(result.lines).toEqual(["[migrate] failed: Error (ER_ACCESS_DENIED_ERROR)"]);
    expectNoSecret(result.lines, "wrong-pw-5d0c");
  });

  it("an unreachable server exits non-zero", async () => {
    const closed = new URL(config.WELLNESS_DATABASE_URL);
    closed.port = "1";
    const result = await run({ ...process.env, WELLNESS_DATABASE_URL: closed.toString() });
    expect(result.code).toBe(1);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatch(/^\[migrate\] failed: \w+ \(ECONNREFUSED\)$/);
  });

  it("leaves the schema migrated for the files that follow", async () => {
    expect(await tables()).toEqual(MIGRATED);
  });
});
