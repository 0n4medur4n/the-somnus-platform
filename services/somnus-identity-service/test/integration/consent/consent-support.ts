import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "drizzle-orm/mysql2/migrator";
import type { Pool } from "mysql2/promise";
import type { ConsentDb } from "../../../src/modules/consent/db/consent-db.client.js";
import { CONSENT_MIGRATIONS_DIR } from "../../../src/modules/consent/db/migrate.js";

/**
 * Test-only helpers for the consent migration tests. They act on the pool's own
 * database (DATABASE()), which the destructive guard has already confirmed is a
 * loopback somnus_consent.
 */

/** Drops every table of the connected database, the migration journal included. */
export async function dropAllConsentTables(pool: Pool): Promise<void> {
  const [rows] = await pool.query(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()",
  );
  for (const { name } of rows as unknown as Array<{ name: string }>) {
    await pool.query(`DROP TABLE IF EXISTS \`${name}\``);
  }
}

type Journal = { entries: Array<{ idx: number; when: number; tag: string }> };

export async function readConsentJournal(): Promise<Journal> {
  return JSON.parse(
    await readFile(join(CONSENT_MIGRATIONS_DIR, "meta", "_journal.json"), "utf8"),
  ) as Journal;
}

/**
 * Migrates up to and including the given journal index, the way Drizzle would
 * have on a database that only knew those migrations: a copy of the folder
 * whose journal stops there. 6 is 0006, the schema live today.
 */
export async function migrateConsentThrough(db: ConsentDb, lastIdx: number): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "consent-migrations-"));
  try {
    await cp(CONSENT_MIGRATIONS_DIR, folder, { recursive: true });
    const journal = await readConsentJournal();
    journal.entries = journal.entries.filter((entry) => entry.idx <= lastIdx);
    await writeFile(join(folder, "meta", "_journal.json"), JSON.stringify(journal));
    await migrate(db, { migrationsFolder: folder });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Runs one .down.sql exactly as the consent down runner and the runbook do. */
export async function runConsentDownFile(pool: Pool, file: string): Promise<void> {
  const raw = await readFile(join(CONSENT_MIGRATIONS_DIR, file), "utf8");
  const statements = raw
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const statement of statements) await pool.query(statement);
}

/** The ENUM definition of a column, as the database reports it. */
export async function columnType(pool: Pool, table: string, column: string): Promise<string> {
  const [rows] = await pool.query(
    "SELECT column_type AS t FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?",
    [table, column],
  );
  return (rows as unknown as Array<{ t: string }>)[0]?.t ?? "";
}

export async function tableNames(pool: Pool): Promise<string[]> {
  const [rows] = await pool.query(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name",
  );
  return (rows as unknown as Array<{ name: string }>).map((r) => r.name);
}

/** The consent tables whose rows must not change, and the ones that carry the purpose ENUM. */
export const CONSENT_DATA_TABLES = [
  "consent_audit_events",
  "consent_purposes",
  "consent_receipts",
  "consent_withdrawals",
  "legal_document_versions",
  "legal_documents",
] as const;

/**
 * A fingerprint of the rows that exist now, per table: SHA-256 over every
 * column of every row, ordered by id. `ids` limits it to rows that existed
 * before, so rows added later do not change it.
 */
export async function rowFingerprints(
  pool: Pool,
  ids?: Record<string, string[]>,
): Promise<{ sums: Record<string, string>; ids: Record<string, string[]> }> {
  const sums: Record<string, string> = {};
  const seen: Record<string, string[]> = {};
  for (const table of CONSENT_DATA_TABLES) {
    const only = ids?.[table];
    const [rows] =
      only === undefined
        ? await pool.query(`SELECT * FROM \`${table}\` ORDER BY id`)
        : only.length === 0
          ? [[]]
          : await pool.query(`SELECT * FROM \`${table}\` WHERE id IN (?) ORDER BY id`, [only]);
    const list = rows as unknown as Array<Record<string, unknown>>;
    seen[table] = list.map((row) => String(row["id"]));
    sums[table] = createHash("sha256")
      .update(
        JSON.stringify(list, (_key, value) =>
          value instanceof Date ? value.toISOString() : value,
        ),
      )
      .digest("hex");
  }
  return { sums, ids: seen };
}

export async function countRows(pool: Pool, table: string, where = "1 = 1"): Promise<number> {
  const [rows] = await pool.query(`SELECT COUNT(*) AS n FROM \`${table}\` WHERE ${where}`);
  return Number((rows as unknown as Array<{ n: number }>)[0]?.n);
}
