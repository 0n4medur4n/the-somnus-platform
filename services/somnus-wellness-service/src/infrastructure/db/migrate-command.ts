import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Pool } from "mysql2/promise";
import {
  loadWellnessConfig,
  WELLNESS_DATABASE,
  type WellnessConfig,
  WellnessConfigError,
} from "../../config/wellness.config.js";
import {
  DRIZZLE_MIGRATIONS_TABLE,
  runWellnessMigrationsUp,
  WELLNESS_MIGRATIONS_DIR,
} from "./migrate.js";
import { createWellnessDb, createWellnessPool } from "./wellness-db.client.js";

/**
 * The migration job of ADR 0034 §3: `node dist/migrate.js`, run once as a Cloud
 * Run Job before the revision that needs the schema. Up only. There is no down
 * path here, and the image carries no down migration file.
 *
 * - The configuration is the service's own (`loadWellnessConfig`): the DSN must
 *   name exactly `somnus_wellness`, and outside development and test TLS is
 *   mandatory. A refusal happens before any connection is opened.
 * - It never prints the DSN, the user, the host or the password. It prints
 *   migration names and counts. A failure prints the error's class and driver
 *   code only: driver messages can name the user.
 * - Re-running is a no-op: Drizzle applies only what its journal table lacks.
 * - Any failure returns a non-zero exit code.
 */

export type MigrateLine = (line: string) => void;

export interface MigrateCommandDeps {
  readonly out: MigrateLine;
  readonly err: MigrateLine;
  readonly createPool: (config: WellnessConfig) => Pool;
}

const DEFAULT_DEPS: MigrateCommandDeps = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  createPool: createWellnessPool,
};

/** The migration tags in the image, in order, from Drizzle's journal. */
export async function readMigrationTags(dir: string = WELLNESS_MIGRATIONS_DIR): Promise<string[]> {
  const raw = await readFile(join(dir, "meta", "_journal.json"), "utf-8");
  const journal = JSON.parse(raw) as { entries?: Array<{ tag?: unknown }> };
  const tags = (journal.entries ?? []).map((entry) => entry.tag);
  if (tags.length === 0 || !tags.every((tag): tag is string => typeof tag === "string")) {
    throw new Error("malformed migration journal");
  }
  return tags;
}

/** How many migrations the database has recorded (0 before the first run). */
async function appliedCount(pool: Pool): Promise<number> {
  const [exists] = await pool.query(
    "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?",
    [DRIZZLE_MIGRATIONS_TABLE],
  );
  if (Number((exists as unknown as Array<{ n: number }>)[0]?.n) === 0) return 0;
  const [rows] = await pool.query(`SELECT COUNT(*) AS n FROM \`${DRIZZLE_MIGRATIONS_TABLE}\``);
  return Number((rows as unknown as Array<{ n: number }>)[0]?.n);
}

/** Class and driver code, never the message: a driver message can name the user. */
export function describeFailure(error: unknown): string {
  const name = error instanceof Error ? error.constructor.name : typeof error;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? `${name} (${code})` : name;
}

export async function runWellnessMigrateCommand(
  env: NodeJS.ProcessEnv,
  deps: MigrateCommandDeps = DEFAULT_DEPS,
): Promise<number> {
  if ((env["WELLNESS_DATABASE_URL"] ?? "") === "") {
    deps.err("[migrate] refused: WELLNESS_DATABASE_URL is not set");
    return 1;
  }

  let config: WellnessConfig;
  try {
    config = loadWellnessConfig(env);
  } catch (error) {
    // The configuration error names fields and rules, never values.
    deps.err(
      error instanceof WellnessConfigError
        ? `[migrate] refused: ${error.message}`
        : `[migrate] refused: ${describeFailure(error)}`,
    );
    return 1;
  }

  let tags: string[];
  try {
    tags = await readMigrationTags();
  } catch (error) {
    deps.err(
      `[migrate] failed: the migration journal could not be read: ${describeFailure(error)}`,
    );
    return 1;
  }

  const pool = deps.createPool(config);
  try {
    const before = await appliedCount(pool);
    deps.out(
      `[migrate] ${WELLNESS_DATABASE}: ${tags.length} migrations in the image, ${before} already applied`,
    );
    if (before > tags.length) {
      deps.err(
        `[migrate] refused: the database records ${before} migrations, this image has ${tags.length}`,
      );
      return 1;
    }

    await runWellnessMigrationsUp(createWellnessDb(pool));

    const after = await appliedCount(pool);
    for (const tag of tags.slice(before, after)) deps.out(`[migrate] applied ${tag}`);
    if (after !== tags.length) {
      deps.err(`[migrate] failed: ${after} of ${tags.length} migrations are recorded`);
      return 1;
    }
    deps.out(
      after === before
        ? `[migrate] nothing to apply; ${after} of ${tags.length} applied`
        : `[migrate] done: ${after - before} applied now, ${after} of ${tags.length} applied`,
    );
    return 0;
  } catch (error) {
    deps.err(`[migrate] failed: ${describeFailure(error)}`);
    return 1;
  } finally {
    await pool.end().catch(() => undefined);
  }
}
