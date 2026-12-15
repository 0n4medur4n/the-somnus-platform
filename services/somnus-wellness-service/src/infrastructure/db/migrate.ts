import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/mysql2/migrator";
import type { Pool } from "mysql2/promise";
import type { WellnessDb } from "./wellness-db.client.js";

/**
 * The service's own migration history (ADR 0034 §3), in `drizzle/` at the
 * service root. The same three levels up from `src/infrastructure/db/` and from
 * `dist/infrastructure/db/`, so source and build find one folder.
 */
export const WELLNESS_MIGRATIONS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "drizzle",
);

/** Drizzle's tracking table. The down path drops it last, leaving the database empty. */
export const DRIZZLE_MIGRATIONS_TABLE = "__drizzle_migrations";

export async function runWellnessMigrationsUp(db: WellnessDb): Promise<void> {
  await migrate(db, { migrationsFolder: WELLNESS_MIGRATIONS_DIR });
}

/** Statements of a `.down.sql` file: comment lines dropped, split on `;`. */
export function downStatements(raw: string): string[] {
  return raw
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

/**
 * Every migration has a hand-written `.down.sql`. They run newest first, then
 * the tracking table goes, so up -> down -> up starts from nothing each time.
 */
export async function runWellnessMigrationsDown(pool: Pool): Promise<void> {
  const files = (await readdir(WELLNESS_MIGRATIONS_DIR))
    .filter((file) => file.endsWith(".down.sql"))
    .sort()
    .reverse();

  for (const file of files) {
    const raw = await readFile(join(WELLNESS_MIGRATIONS_DIR, file), "utf-8");
    for (const statement of downStatements(raw)) {
      await pool.query(statement);
    }
  }
  await pool.query(`DROP TABLE IF EXISTS \`${DRIZZLE_MIGRATIONS_TABLE}\``);
}
