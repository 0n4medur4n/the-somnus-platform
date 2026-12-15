/**
 * Applies or reverts the wellness migrations on a LOCAL database (docker-compose
 * or CI's loopback container). Usage: `pnpm db:migrate` / `pnpm db:migrate:down`.
 *
 * The configuration is the service's own (fail closed: the DSN must name
 * `somnus_wellness`). "down" drops what the migrations created, so it goes
 * through the destructive guard first: loopback only, explicit opt-in.
 */
import { loadWellnessConfig } from "../src/config/wellness.config.js";
import {
  runWellnessMigrationsDown,
  runWellnessMigrationsUp,
} from "../src/infrastructure/db/migrate.js";
import {
  createWellnessDb,
  createWellnessPool,
} from "../src/infrastructure/db/wellness-db.client.js";
import { assertWellnessDestructiveTarget } from "../test/destructive-guard.js";

const direction = process.argv[2];
if (direction !== "up" && direction !== "down") {
  console.error("[migrate] usage: migrate.ts up|down");
  process.exit(2);
}

const config = loadWellnessConfig(process.env);
if (direction === "down") assertWellnessDestructiveTarget(config.WELLNESS_DATABASE_URL);

const pool = createWellnessPool(config);
try {
  if (direction === "up") await runWellnessMigrationsUp(createWellnessDb(pool));
  else await runWellnessMigrationsDown(pool);
  console.warn(`[migrate] somnus_wellness migrated ${direction}`);
} finally {
  await pool.end();
}
