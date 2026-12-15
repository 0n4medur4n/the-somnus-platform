import { getTableName } from "drizzle-orm";
import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WELLNESS_TABLES } from "../../src/infrastructure/db/repositories/erasure.repository.js";
import { openDatabase } from "./support/harness.js";

/**
 * ADR 0036 test 6: idempotency records hold no kind, payload or date (ADR 0035
 * conflict 4). Read from the migrated database, not from the Drizzle schema, so
 * a column added by hand in a migration is caught too. Plus: every table of the
 * database is one the service knows and erases (ADR 0035 test 9 depends on it).
 */

let pool: Pool;

type Column = { c: string; type: string };

async function columnsOf(table: string): Promise<Column[]> {
  const [rows] = await pool.query(
    `SELECT column_name AS c, data_type AS type FROM information_schema.columns
      WHERE table_schema = DATABASE() AND table_name = ? ORDER BY ordinal_position`,
    [table],
  );
  return rows as unknown as Column[];
}

beforeAll(async () => {
  ({ pool } = await openDatabase());
});

afterAll(async () => {
  await pool.end();
});

describe("idempotency_records holds no kind, payload or date (ADR 0036 test 6)", () => {
  it("has exactly the five columns of ADR 0036 §2", async () => {
    expect((await columnsOf("idempotency_records")).map((c) => c.c)).toEqual([
      "user_id",
      "device_id",
      "idempotency_key",
      "device_seq",
      "position",
    ]);
  });

  it("no column is a date or time, or is named for a kind, payload, result or time", async () => {
    const columns = await columnsOf("idempotency_records");
    expect(columns.filter((c) => /date|time|year/i.test(c.type))).toEqual([]);
    expect(
      columns.filter((c) => /kind|payload|result|body|date|time|_at$|created|updated/i.test(c.c)),
    ).toEqual([]);
  });
});

describe("the database holds only the service's own tables", () => {
  it("every table is in the Drizzle schema, and so in the erase", async () => {
    const [rows] = await pool.query(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name <> '__drizzle_migrations' ORDER BY table_name",
    );
    const inDatabase = (rows as unknown as Array<{ name: string }>).map((r) => r.name);
    expect(inDatabase).toEqual(WELLNESS_TABLES.map((t) => getTableName(t)).sort());
    expect(inDatabase).toEqual(["devices", "idempotency_records", "person_sequences"]);
  });

  it("every table carries user_id", async () => {
    for (const table of WELLNESS_TABLES) {
      expect((await columnsOf(getTableName(table))).map((c) => c.c)).toContain("user_id");
    }
  });
});
