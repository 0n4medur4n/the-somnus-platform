/**
 * Migrate somnus_consent only. Default is a read-only check.
 * `node --import @swc-node/register/esm-register scripts/migrate-consent.ts --apply`
 * applies journal entries that are still pending, then prints the same check.
 *
 * Does not read DATABASE_URL except to refuse when it is present, and does not
 * migrate somnus_identity. See docs/runbooks/consent-migration.md.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { migrate } from "drizzle-orm/mysql2/migrator";
import type { RowDataPacket } from "mysql2";
import { createConsentDb, createConsentPool } from "../src/modules/consent/db/consent-db.client.js";
import { CONSENT_MIGRATIONS_DIR } from "../src/modules/consent/db/migrate.js";
import {
  ConsentMigrationRefusal,
  type JournalEntry,
  pendingTags,
  readConsentTarget,
  targetLine,
} from "./consent-migration.js";

type VersionRow = RowDataPacket & {
  purpose_key: string;
  locale: string;
  version: number | string;
};

type CursorRow = RowDataPacket & { created_at: number | string };

const VERSIONS_SQL = `SELECT d.purpose_key AS purpose_key, v.locale AS locale, MAX(v.version) AS version
FROM legal_documents d
INNER JOIN legal_document_versions v ON v.legal_document_id = d.id
GROUP BY d.purpose_key, v.locale
ORDER BY d.purpose_key, v.locale`;

function isMissingTable(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "errno" in error &&
    (error as { errno: unknown }).errno === 1146
  );
}

function safeDetail(error: unknown, secret: string): string {
  const message = error instanceof Error ? error.message : "unknown error";
  if ((secret && message.includes(secret)) || message.includes("mysql://")) {
    return "the database refused the connection";
  }
  return message;
}

async function readJournal(): Promise<JournalEntry[]> {
  const raw = await readFile(join(CONSENT_MIGRATIONS_DIR, "meta", "_journal.json"), "utf8");
  const journal = JSON.parse(raw) as { entries?: JournalEntry[] };
  if (!Array.isArray(journal.entries)) {
    throw new ConsentMigrationRefusal("The consent journal has no entries.");
  }
  return journal.entries;
}

function report(line: string): void {
  process.stdout.write(`${line}\n`);
}

function printLines(label: string, tags: readonly string[]): void {
  if (tags.length === 0) {
    report(`${label} none`);
    return;
  }
  for (const tag of tags) report(`${label} ${tag}`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--apply")) {
    throw new ConsentMigrationRefusal("The only accepted flag is --apply.");
  }
  const apply = args.includes("--apply");
  const target = readConsentTarget(process.env);
  // Host and database name only. The address itself stays in the driver.
  report(targetLine(target));
  report(`mode ${apply ? "apply" : "check"}`);

  const pool = createConsentPool({
    CONSENT_DATABASE_URL: target.url,
    CONSENT_DB_POOL_SIZE: 1,
    CONSENT_DB_SSL: target.ssl,
  });
  try {
    let lastCreatedAt: number | null = null;
    try {
      const [rows] = await pool.query<CursorRow[]>(
        "SELECT created_at FROM `__drizzle_migrations` ORDER BY created_at DESC LIMIT 1",
      );
      const cursor = rows[0]?.created_at;
      lastCreatedAt = cursor === undefined ? null : Number(cursor);
      if (lastCreatedAt !== null && !Number.isFinite(lastCreatedAt)) {
        throw new ConsentMigrationRefusal("The migration journal cursor is not a number.");
      }
    } catch (error) {
      if (!isMissingTable(error)) throw error;
    }

    const journal = await readJournal();
    const pending = pendingTags(journal, lastCreatedAt);
    if (!apply) {
      printLines("pending", pending);
      await printVersions(pool);
      return;
    }

    const before = await countVersions(pool);
    if (pending.length > 0) {
      await migrate(createConsentDb(pool), { migrationsFolder: CONSENT_MIGRATIONS_DIR });
    }
    const after = await countVersions(pool);
    printLines("applied", pending);
    report(`new_rows ${after - before}`);
    await printVersions(pool);
  } finally {
    await pool.end();
  }
}

async function countVersions(pool: ReturnType<typeof createConsentPool>): Promise<number> {
  try {
    const [rows] = await pool.query<Array<RowDataPacket & { n: number | string }>>(
      "SELECT COUNT(*) AS n FROM legal_document_versions",
    );
    return Number(rows[0]?.n ?? 0);
  } catch (error) {
    if (isMissingTable(error)) return 0;
    throw error;
  }
}

async function printVersions(pool: ReturnType<typeof createConsentPool>): Promise<void> {
  try {
    const [rows] = await pool.query<VersionRow[]>(VERSIONS_SQL);
    if (rows.length === 0) {
      report("versions none");
      return;
    }
    for (const row of rows) {
      report(`version ${row.purpose_key} ${row.locale} ${Number(row.version)}`);
    }
  } catch (error) {
    if (isMissingTable(error)) {
      report("versions none");
      return;
    }
    throw error;
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof ConsentMigrationRefusal) {
    console.error(`consent migration refused: ${error.message}`);
  } else {
    console.error(
      `consent migration failed: ${safeDetail(error, process.env.CONSENT_DATABASE_URL ?? "")}`,
    );
  }
  process.exitCode = 1;
}
