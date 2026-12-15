import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { personScope } from "../../src/domain/person-scope.js";
import { PersonSequencesRepository } from "../../src/infrastructure/db/repositories/person-sequences.repository.js";
import type { WellnessDb } from "../../src/infrastructure/db/wellness-db.client.js";
import {
  buildApp,
  type Harness,
  item,
  newDevice,
  openDatabase,
  rowsOfPerson,
  sync,
  userId,
} from "./support/harness.js";

/**
 * ADR 0036 test 7: the receive position is per person, strictly increasing in
 * commit order, and never a date. 50 writes of one person arrive at once, from
 * 50 devices, each its own request; they must take positions 1..50, each write
 * must see exactly the writes with a smaller position (commit order), and
 * another person's counter must not move.
 */

const A = userId();
const B = userId();
let h: Harness;
let pool: Pool;
let db: WellnessDb;

beforeAll(async () => {
  ({ pool, db } = await openDatabase());
  h = await buildApp({ testAccounts: `${A},${B}`, kinds: ["test.probe"] });
});

afterAll(async () => {
  await h.close();
  await pool.end();
});

describe("receive position (ADR 0036 §4, test 7)", () => {
  it("50 parallel writes of one person get positions 1..50, strictly increasing in commit order", async () => {
    // B already has a counter; it must not move.
    await sync(h.app, B, newDevice(), [item(1), item(2)]);
    const scopeB = personScope(B);
    if (!scopeB) throw new Error("bad fixture");
    const bBefore = await new PersonSequencesRepository(db).current(scopeB);
    expect(bBefore).toBe(2);

    // A has never written: no person_sequences row exists, so the 50 writes
    // also race to create it (the first write of a person, ADR 0036 §4).
    expect(await rowsOfPerson(pool, A)).toEqual({
      devices: 0,
      idempotency_records: 0,
      person_sequences: 0,
    });

    const responses = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        sync(h.app, A, newDevice(), [item(1, "test.probe", `w${i}`)]),
      ),
    );
    expect(responses.map((r) => r.statusCode)).toEqual(Array(50).fill(200));

    const ofA = h.applied.filter((a) => a.userId === A);
    expect(ofA).toHaveLength(50);
    // In the order they applied (commit order, since the person row is locked):
    // positions strictly increase, by one, from 1.
    expect(ofA.map((a) => a.position)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    // Each write saw exactly the writes before it.
    for (const a of ofA) expect(a.visibleBefore).toBe(a.position - 1);
    // Distinct.
    expect(new Set(ofA.map((a) => a.position)).size).toBe(50);

    const scopeA = personScope(A);
    if (!scopeA) throw new Error("bad fixture");
    expect(await new PersonSequencesRepository(db).current(scopeA)).toBe(50);
    expect(await new PersonSequencesRepository(db).current(scopeB)).toBe(bBefore);
  });

  it("the position is an integer with no AUTO_INCREMENT, and no date column exists to order by", async () => {
    const [columns] = await pool.query(
      `SELECT table_name AS t, column_name AS c, data_type AS type, extra
         FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name <> '__drizzle_migrations'`,
    );
    const rows = columns as unknown as Array<{ t: string; c: string; type: string; extra: string }>;
    const position = rows.filter((r) => r.c === "position" || r.c === "last_position");
    expect(position.map((r) => `${r.t}.${r.c}:${r.type}`).sort()).toEqual([
      "idempotency_records.position:bigint",
      "person_sequences.last_position:bigint",
    ]);
    expect(rows.filter((r) => /auto_increment/i.test(r.extra))).toEqual([]);
    expect(rows.filter((r) => /date|time|year/i.test(r.type))).toEqual([]);
  });
});
