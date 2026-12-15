import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { UUIDv7 } from "@somnus/api-contracts";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import mysql, { type Pool } from "mysql2/promise";
import { describe, expect, it } from "vitest";
import { PasskeyPendingLimit } from "../src/domain/passkey/passkey.js";
import { MIGRATIONS_DIR } from "../src/infrastructure/db/migrate.js";
import { PasskeyCredentialsRepository } from "../src/infrastructure/db/repositories/passkey-credentials.repository.js";
import { PasskeyUserHandlesRepository } from "../src/infrastructure/db/repositories/passkey-user-handles.repository.js";
import { UsersRepository } from "../src/infrastructure/db/repositories/users.repository.js";
import * as schema from "../src/infrastructure/db/schema/index.js";

/**
 * Smoke test for the two passkey transactions that use SELECT ... FOR UPDATE.
 * ADR 0027 task 2.4 depends on them. A plain SELECT after the lock is a
 * snapshot read on TiDB and would not see a row another transaction committed
 * while this one waited.
 *
 * The normal suite does not run this. It never reads DATABASE_URL and it
 * refuses every database except somnus_passkey_lock_scratch, including
 * somnus_identity. Create that empty database yourself, then:
 *
 *   $env:PASSKEY_LOCK_TEST_URL = '<mysql address of somnus_passkey_lock_scratch>'
 *   $env:PASSKEY_LOCK_TEST_SSL = 'true'   # or false for a local server
 *   pnpm --filter @somnus/identity-service test:passkey-lock
 *
 * Do not point it at somnus_identity. The test migrates the empty scratch
 * database and deletes only the rows it inserts.
 */
export const PASSKEY_LOCK_SCRATCH_DATABASE = "somnus_passkey_lock_scratch";

const FORBIDDEN_DATABASES = new Set([
  "somnus_identity",
  "somnus_consent",
  "somnus_morpheo",
  "somnus_reporting",
  "somnus_content",
  "somnus_notifications",
  "somnus_audit",
  "somnus_drive",
]);

const enabled = process.env["PASSKEY_LOCK_TEST"] === "1";

describe.skipIf(!enabled)("passkey FOR UPDATE smoke (scratch database only)", () => {
  it("serializes the pending cap and a first sign-in on the handle row", async () => {
    const url = process.env["PASSKEY_LOCK_TEST_URL"];
    const ssl = process.env["PASSKEY_LOCK_TEST_SSL"];
    if (!url) throw new Error("PASSKEY_LOCK_TEST_URL is not set.");
    if (ssl !== "true" && ssl !== "false")
      throw new Error("PASSKEY_LOCK_TEST_SSL must be true or false.");
    const database = databaseName(url);
    if (FORBIDDEN_DATABASES.has(database) || database !== PASSKEY_LOCK_SCRATCH_DATABASE) {
      throw new Error(
        `Refusing database ${database}. Create an empty ${PASSKEY_LOCK_SCRATCH_DATABASE}.`,
      );
    }

    const pool = mysql.createPool({
      uri: url,
      connectionLimit: 4,
      ...(ssl === "true" ? { ssl: { minVersion: "TLSv1.2" as const } } : {}),
    });
    try {
      const [current] = await pool.query<Array<{ name: string }>>("SELECT DATABASE() AS name");
      if (current[0]?.name !== PASSKEY_LOCK_SCRATCH_DATABASE) {
        throw new Error("Connected database is not the scratch database.");
      }
      await migrateEmptyScratch(pool);

      const db = drizzle(pool, { schema, mode: "default" });
      const users = new UsersRepository(db);
      const handles = new PasskeyUserHandlesRepository(db);
      const userId = await users.create({ email: `lock-smoke-${Date.now()}@example.com` });
      await handles.getOrCreateForUser({ userId });

      const left = repo(url, ssl === "true");
      const right = repo(url, ssl === "true");
      try {
        const pending = future();
        const raced = await Promise.allSettled([
          left.credentials.createUnderPendingCap(
            { userId },
            credential(userId, 1, pending),
            1,
            new Date(),
            true,
          ),
          right.credentials.createUnderPendingCap(
            { userId },
            credential(userId, 2, pending),
            1,
            new Date(),
            true,
          ),
        ]);
        const fulfilled = raced.filter((result) => result.status === "fulfilled");
        const rejected = raced.filter((result) => result.status === "rejected");
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(PasskeyPendingLimit);

        await assertForUpdateBlocksPlainSelectDoesNot(pool, userId);

        const [stored] = await pool.query<Array<{ credential_id: Buffer }>>(
          "SELECT credential_id FROM passkey_credentials WHERE user_id = ?",
          [userId],
        );
        const storedId = stored[0]?.credential_id;
        expect(Buffer.isBuffer(storedId)).toBe(true);
        const signIn = await Promise.all([
          left.credentials.completePendingSignIn({ userId }, storedId as Buffer, 0, 0, new Date()),
          right.credentials.completePendingSignIn({ userId }, storedId as Buffer, 0, 0, new Date()),
        ]);
        expect(signIn.filter((result) => result.activated)).toHaveLength(1);
      } finally {
        await left.pool.end();
        await right.pool.end();
        await pool.query("DELETE FROM passkey_credentials WHERE user_id = ?", [userId]);
        await pool.query("DELETE FROM passkey_user_handles WHERE user_id = ?", [userId]);
        await pool.query("DELETE FROM users WHERE id = ?", [userId]);
      }
    } finally {
      await pool.end();
    }
  });
});

function databaseName(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("PASSKEY_LOCK_TEST_URL could not be parsed.");
  }
  return decodeURIComponent(parsed.pathname.replace(/^\//, "").replace(/\/$/, ""));
}

async function migrateEmptyScratch(pool: Pool): Promise<void> {
  const [rows] = await pool.query<Array<{ name: string }>>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()",
  );
  if (rows.length === 0) {
    await migrate(drizzle(pool, { mode: "default" }), { migrationsFolder: MIGRATIONS_DIR });
    return;
  }
  const created = readMigrationTableNames();
  for (const row of rows) {
    if (row.name !== "__drizzle_migrations" && !created.has(row.name)) {
      throw new Error(
        `Scratch database has an unexpected table (${row.name}). Use an empty database.`,
      );
    }
  }
}

function readMigrationTableNames(): Set<string> {
  const folder = join(dirname(fileURLToPath(import.meta.url)), "../migrations");
  const names = new Set<string>();
  const journal = JSON.parse(readFileSync(join(folder, "meta/_journal.json"), "utf8")) as {
    entries: Array<{ tag: string }>;
  };
  for (const entry of journal.entries) {
    const sql = readFileSync(join(folder, `${entry.tag}.sql`), "utf8");
    for (const match of sql.matchAll(/CREATE TABLE `([^`]+)`/g)) names.add(match[1] ?? "");
  }
  return names;
}

function repo(url: string, ssl: boolean) {
  const pool = mysql.createPool({
    uri: url,
    connectionLimit: 1,
    ...(ssl ? { ssl: { minVersion: "TLSv1.2" as const } } : {}),
  });
  const db = drizzle(pool, { schema, mode: "default" });
  return { pool, credentials: new PasskeyCredentialsRepository(db) };
}

function credential(userId: string, seed: number, pendingExpiresAt: Date) {
  return {
    userId: userId as ReturnType<typeof UUIDv7>,
    credentialId: credentialId(seed),
    publicKey: bytes(64, seed + 3),
    coseAlgorithm: -7,
    transports: ["internal"] as Array<"internal">,
    aaguid: bytes(16, seed + 9),
    backupEligible: true,
    backupState: false,
    name: "scratch",
    pendingExpiresAt,
  };
}

function credentialId(seed: number): Buffer {
  const id = bytes(32, seed);
  id[0] = 0x00;
  id[1] = 0xff;
  return id;
}

function bytes(length: number, seed: number): Buffer {
  const buffer = Buffer.alloc(length);
  for (let i = 0; i < length; i++) buffer[i] = (seed + i) & 0xff;
  return buffer;
}

function future(): Date {
  return new Date(Date.now() + 60 * 60 * 1000);
}

/**
 * FOR UPDATE outside an explicit transaction does not lock on TiDB, so this
 * check must use a transaction, as createUnderPendingCap and
 * completePendingSignIn do. The plain SELECT stays autocommit and must finish
 * in under a second.
 */
async function assertForUpdateBlocksPlainSelectDoesNot(pool: Pool, userId: string): Promise<void> {
  const hold = await pool.getConnection();
  const waiter = await pool.getConnection();
  let holdOpen = false;
  let waiterOpen = false;
  let waiting: Promise<void> | undefined;
  try {
    await hold.beginTransaction();
    holdOpen = true;
    await hold.query("SELECT id FROM passkey_user_handles WHERE user_id = ? FOR UPDATE", [userId]);
    const started = Date.now();
    await pool.query("SELECT id FROM passkey_user_handles WHERE user_id = ?", [userId]);
    expect(Date.now() - started).toBeLessThan(1_000);
    let finished = false;
    waiting = (async () => {
      await waiter.beginTransaction();
      waiterOpen = true;
      await waiter.query("SELECT id FROM passkey_user_handles WHERE user_id = ? FOR UPDATE", [
        userId,
      ]);
      finished = true;
    })();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(finished).toBe(false);
    await hold.commit();
    holdOpen = false;
    await waiting;
    expect(finished).toBe(true);
    await waiter.commit();
    waiterOpen = false;
  } finally {
    if (holdOpen) {
      try {
        await hold.rollback();
      } catch {
        // Already committed or closed.
      }
    }
    if (waiting) {
      try {
        await waiting;
      } catch {
        // The waiter failed before it could take the lock.
      }
    }
    if (waiterOpen) {
      try {
        await waiter.rollback();
      } catch {
        // Already committed or closed.
      }
    }
    hold.release();
    waiter.release();
  }
}
