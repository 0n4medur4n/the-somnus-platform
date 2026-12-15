import { randomBytes } from "node:crypto";
import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadWellnessConfig, WELLNESS_DATABASE } from "../../src/config/wellness.config.js";
import {
  runWellnessMigrationsDown,
  runWellnessMigrationsUp,
} from "../../src/infrastructure/db/migrate.js";
import {
  createWellnessDb,
  createWellnessPool,
} from "../../src/infrastructure/db/wellness-db.client.js";
import { assertWellnessDestructiveTarget } from "../destructive-guard.js";

/**
 * ADR 0034 test 3, integration half: a database user with grants on
 * somnus_wellness only (the grants the owner gives the real user, mirrored on
 * the loopback container) cannot read a second schema, and those grants are
 * enough to run the service's migrations.
 *
 * Loopback only: the destructive guard runs first. The probe user's password
 * is random per run and never written anywhere.
 */

const PROBE_USER = "wellness_grants_probe";
const OTHER_SCHEMA = "somnus_grants_probe_other";
/** The privileges the service's user needs on its own schema: data plus migrations. */
const WELLNESS_USER_PRIVILEGES =
  "SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES";

const config = loadWellnessConfig(process.env);
const password = randomBytes(18).toString("base64url");
let root: Pool;
let probe: Pool;

beforeAll(async () => {
  assertWellnessDestructiveTarget(config.WELLNESS_DATABASE_URL);
  root = createWellnessPool(config);
  await root.query(`DROP USER IF EXISTS '${PROBE_USER}'@'%'`);
  await root.query(`DROP DATABASE IF EXISTS \`${OTHER_SCHEMA}\``);
  await root.query(`CREATE DATABASE \`${OTHER_SCHEMA}\``);
  await root.query(`CREATE TABLE \`${OTHER_SCHEMA}\`.\`people\` (id INT PRIMARY KEY)`);
  await root.query(`INSERT INTO \`${OTHER_SCHEMA}\`.\`people\` VALUES (1)`);
  await root.query(`CREATE USER '${PROBE_USER}'@'%' IDENTIFIED BY ?`, [password]);
  await root.query(
    `GRANT ${WELLNESS_USER_PRIVILEGES} ON \`${WELLNESS_DATABASE}\`.* TO '${PROBE_USER}'@'%'`,
  );

  const url = new URL(config.WELLNESS_DATABASE_URL);
  url.username = PROBE_USER;
  url.password = password;
  probe = createWellnessPool({ ...config, WELLNESS_DATABASE_URL: url.toString() });
});

afterAll(async () => {
  await probe?.end();
  await root.query(`DROP USER IF EXISTS '${PROBE_USER}'@'%'`);
  await root.query(`DROP DATABASE IF EXISTS \`${OTHER_SCHEMA}\``);
  await root.end();
});

describe("own database, own user, no other schema (ADR 0034 §3, test 3)", () => {
  it("the probe user reaches somnus_wellness", async () => {
    const [rows] = await probe.query("SELECT DATABASE() AS name");
    expect((rows as unknown as Array<{ name: string }>)[0]?.name).toBe(WELLNESS_DATABASE);
  });

  it("cannot SELECT from a second schema", async () => {
    await expect(probe.query(`SELECT * FROM \`${OTHER_SCHEMA}\`.\`people\``)).rejects.toMatchObject(
      {
        code: expect.stringMatching(/^ER_(TABLEACCESS|DBACCESS)_DENIED_ERROR$/),
      },
    );
  });

  it("does not even see the second schema, nor the system's user table", async () => {
    const [rows] = await probe.query("SHOW DATABASES");
    const names = (rows as unknown as Array<{ Database: string }>).map((r) => r.Database);
    expect(names).not.toContain(OTHER_SCHEMA);
    await expect(probe.query("SELECT user FROM mysql.user")).rejects.toMatchObject({
      code: expect.stringMatching(/DENIED/),
    });
  });

  it("the grants are enough to run the migrations down and up", async () => {
    await runWellnessMigrationsDown(probe);
    await runWellnessMigrationsUp(createWellnessDb(probe));
    const [rows] = await probe.query(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name",
    );
    expect((rows as unknown as Array<{ name: string }>).map((r) => r.name)).toEqual([
      "__drizzle_migrations",
      "devices",
      "idempotency_records",
      "person_sequences",
    ]);
  });
});
