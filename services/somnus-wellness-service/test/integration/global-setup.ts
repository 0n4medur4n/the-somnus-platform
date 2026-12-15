import { loadWellnessConfig } from "../../src/config/wellness.config.js";
import { createWellnessPool } from "../../src/infrastructure/db/wellness-db.client.js";
import { assertWellnessDestructiveTarget } from "../destructive-guard.js";

/**
 * Clean slate before the integration suite: drops every table in
 * `somnus_wellness`, the migration journal included. Guarded first, before any
 * pool: loopback only, explicit opt-in (test/destructive-guard.ts). CI wires the
 * target in ci.yml's wellness-service job; test/architecture/
 * ci-destructive-guard-wiring.test.ts proves that job hands this a loopback DSN.
 */
export default async function setup(): Promise<void> {
  const config = loadWellnessConfig(process.env);
  assertWellnessDestructiveTarget(config.WELLNESS_DATABASE_URL);

  const pool = createWellnessPool(config);
  try {
    const [rows] = await pool.query(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()",
    );
    for (const { name } of rows as unknown as Array<{ name: string }>) {
      await pool.query(`DROP TABLE IF EXISTS \`${name}\``);
    }
  } finally {
    await pool.end();
  }
}
