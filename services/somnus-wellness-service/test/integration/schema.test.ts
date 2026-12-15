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

describe("ids and keys compare byte for byte (binary collation, as on TiDB)", () => {
  const ID_COLUMNS = [
    "devices.device_id",
    "devices.secret_hash",
    "devices.user_id",
    "idempotency_records.device_id",
    "idempotency_records.idempotency_key",
    "idempotency_records.user_id",
    "person_sequences.user_id",
  ];

  async function textColumns(): Promise<Array<{ col: string; collation: string }>> {
    const [rows] = await pool.query(
      `SELECT CONCAT(table_name, ".", column_name) AS col, collation_name AS collation
         FROM information_schema.columns
        WHERE table_schema = DATABASE() AND table_name <> "__drizzle_migrations"
          AND collation_name IS NOT NULL
        ORDER BY col`,
    );
    return rows as unknown as Array<{ col: string; collation: string }>;
  }

  it("every text column is an id or key column, and each is utf8mb4_bin", async () => {
    expect(await textColumns()).toEqual(
      ID_COLUMNS.map((col) => ({ col, collation: "utf8mb4_bin" })),
    );
  });

  it("two ids that differ only in case are two different values", async () => {
    const lower = "9b2f1c3e-4a5d-4e6f-8a7b-1c2d3e4f5a6b";
    const upper = lower.toUpperCase();
    const hash = "0".repeat(64);
    try {
      await pool.query(
        "INSERT INTO devices (device_id, user_id, secret_hash) VALUES (?, ?, ?), (?, ?, ?)",
        [lower, lower, hash, upper, upper, hash.replace("0", "A")],
      );
      const [byDevice] = await pool.query("SELECT COUNT(*) AS n FROM devices WHERE device_id = ?", [
        lower,
      ]);
      expect(Number((byDevice as unknown as Array<{ n: number }>)[0]?.n)).toBe(1);
      const [byHash] = await pool.query("SELECT COUNT(*) AS n FROM devices WHERE secret_hash = ?", [
        hash,
      ]);
      expect(Number((byHash as unknown as Array<{ n: number }>)[0]?.n)).toBe(1);
    } finally {
      await pool.query("DELETE FROM devices WHERE device_id IN (?, ?)", [lower, upper]);
    }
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
