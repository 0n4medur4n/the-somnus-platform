import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadWellnessConfig, WELLNESS_DATABASE } from "../../src/config/wellness.config.js";
import {
  DRIZZLE_MIGRATIONS_TABLE,
  runWellnessMigrationsDown,
  runWellnessMigrationsUp,
} from "../../src/infrastructure/db/migrate.js";
import {
  createWellnessDb,
  createWellnessPool,
  type WellnessDb,
} from "../../src/infrastructure/db/wellness-db.client.js";

/**
 * The migrations against a real MySQL 8.4 on loopback (build plan §19): up
 * creates exactly the sync core tables (0000 creates none, 0001 the three of
 * ADR 0036), each migration is recorded once, and down reverses to an empty
 * database, every time. Other files leave the schema migrated, so this one
 * starts from down.
 */
let pool: Pool;
let db: WellnessDb;

async function tables(): Promise<string[]> {
  const [rows] = await pool.query(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name",
  );
  return (rows as unknown as Array<{ name: string }>).map((row) => row.name);
}

async function appliedMigrations(): Promise<number> {
  const [rows] = await pool.query(`SELECT COUNT(*) AS n FROM \`${DRIZZLE_MIGRATIONS_TABLE}\``);
  return Number((rows as unknown as Array<{ n: number }>)[0]?.n);
}

const MIGRATED = [DRIZZLE_MIGRATIONS_TABLE, "devices", "idempotency_records", "person_sequences"];
const MIGRATIONS = 2;

beforeAll(async () => {
  pool = createWellnessPool(loadWellnessConfig(process.env));
  db = createWellnessDb(pool);
  await runWellnessMigrationsDown(pool);
});

afterAll(async () => {
  await pool.end();
});

describe("somnus_wellness migrations", () => {
  it("connects to somnus_wellness and nothing else", async () => {
    const [rows] = await pool.query("SELECT DATABASE() AS name");
    expect((rows as unknown as Array<{ name: string }>)[0]?.name).toBe(WELLNESS_DATABASE);
  });

  it("starts from an empty database", async () => {
    expect(await tables()).toEqual([]);
  });

  it("up creates the journal and the three sync core tables, one entry per migration", async () => {
    await runWellnessMigrationsUp(db);
    expect(await tables()).toEqual(MIGRATED);
    expect(await appliedMigrations()).toBe(MIGRATIONS);
  });

  it("up again is a no-op", async () => {
    await runWellnessMigrationsUp(db);
    expect(await appliedMigrations()).toBe(MIGRATIONS);
  });

  it("down leaves the database empty", async () => {
    await runWellnessMigrationsDown(pool);
    expect(await tables()).toEqual([]);
  });

  it("down then up returns to the same state (reversible)", async () => {
    await runWellnessMigrationsUp(db);
    expect(await tables()).toEqual(MIGRATED);
    expect(await appliedMigrations()).toBe(MIGRATIONS);
    await runWellnessMigrationsDown(pool);
    expect(await tables()).toEqual([]);
  });
});

describe("TLS", () => {
  it("with WELLNESS_DB_SSL on, a server certificate that cannot be verified is refused", async () => {
    // The loopback container serves a self-signed certificate. With TLS on, the
    // pool verifies it and fails, instead of falling back to plaintext.
    const tlsPool = createWellnessPool({
      ...loadWellnessConfig(process.env),
      WELLNESS_DB_SSL: true,
    });
    try {
      await expect(tlsPool.query("SELECT 1")).rejects.toThrow();
    } finally {
      await tlsPool.end();
    }
  });
});
