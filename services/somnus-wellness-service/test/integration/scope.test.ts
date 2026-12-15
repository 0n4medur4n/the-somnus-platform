import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashDeviceSecret } from "../../src/domain/device-secret.js";
import { type PersonScope, personScope } from "../../src/domain/person-scope.js";
import { DevicesRepository } from "../../src/infrastructure/db/repositories/devices.repository.js";
import { ErasureRepository } from "../../src/infrastructure/db/repositories/erasure.repository.js";
import { IdempotencyRepository } from "../../src/infrastructure/db/repositories/idempotency.repository.js";
import { PersonSequencesRepository } from "../../src/infrastructure/db/repositories/person-sequences.repository.js";
import type { WellnessDb } from "../../src/infrastructure/db/wellness-db.client.js";
import { openDatabase, rowsOfPerson, userId, uuid4 } from "./support/harness.js";

/**
 * ADR 0034 test 4 (integration half): person B's scope never returns or
 * changes person A's rows, for every method of every scoped repository. A
 * writes first; then every method is called with B's scope and A's ids, and
 * A's rows must be exactly as they were.
 */

let pool: Pool;
let db: WellnessDb;

function scopeOf(id: string): PersonScope {
  const scope = personScope(id);
  if (!scope) throw new Error("bad fixture");
  return scope;
}

const A = scopeOf(userId());
const B = scopeOf(userId());
const DEVICE_A = uuid4();
const KEY_A = uuid4();

beforeAll(async () => {
  ({ pool, db } = await openDatabase());
  const sequences = new PersonSequencesRepository(db);
  await sequences.lock(A);
  await sequences.nextPosition(A);
  await sequences.nextPosition(A);
  const devices = new DevicesRepository(db);
  expect(await devices.register(A, DEVICE_A, hashDeviceSecret("a"))).toBe(true);
  await devices.setHighWater(A, DEVICE_A, 2);
  const keys = new IdempotencyRepository(db);
  await keys.record(A, { deviceId: DEVICE_A, idempotencyKey: KEY_A, deviceSeq: 1, position: 1 });
  await keys.record(A, { deviceId: DEVICE_A, idempotencyKey: uuid4(), deviceSeq: 2, position: 2 });
});

afterAll(async () => {
  await pool.end();
});

describe("person scope on every repository (ADR 0034 §4, test 4)", () => {
  it("A's rows exist, as the fixture wrote them", async () => {
    expect(await rowsOfPerson(pool, A.userId)).toEqual({
      devices: 1,
      idempotency_records: 2,
      person_sequences: 1,
    });
  });

  it("PersonSequencesRepository: B reads 0 and moving B's counter leaves A's", async () => {
    const sequences = new PersonSequencesRepository(db);
    expect(await sequences.current(B)).toBe(0);
    await sequences.lock(B);
    expect(await sequences.nextPosition(B)).toBe(1);
    expect(await sequences.current(A)).toBe(2);
  });

  it("DevicesRepository: B cannot find, read, move or take A's device", async () => {
    const devices = new DevicesRepository(db);
    expect(await devices.findForUpdate(B, DEVICE_A)).toBeNull();
    expect(await devices.highWater(B, DEVICE_A)).toBe(0);
    await devices.setHighWater(B, DEVICE_A, 99);
    expect(await devices.highWater(A, DEVICE_A)).toBe(2);
    expect(await devices.register(B, DEVICE_A, hashDeviceSecret("b"))).toBe(false);
    expect((await devices.findForUpdate(A, DEVICE_A))?.secretHash).toBe(hashDeviceSecret("a"));
  });

  it("IdempotencyRepository: B sees none of A's keys and cannot drop them", async () => {
    const keys = new IdempotencyRepository(db);
    expect(await keys.has(B, DEVICE_A, KEY_A)).toBe(false);
    expect(await keys.count(B, DEVICE_A)).toBe(0);
    expect(await keys.list(B)).toEqual([]);
    await keys.dropThrough(B, DEVICE_A, 1_000_000);
    expect(await keys.count(A, DEVICE_A)).toBe(2);
    expect(await keys.has(A, DEVICE_A, KEY_A)).toBe(true);
  });

  it("ErasureRepository: B's erase removes B and nothing of A", async () => {
    const before = await rowsOfPerson(pool, A.userId);
    await new ErasureRepository(db).eraseAll(B);
    expect(await rowsOfPerson(pool, A.userId)).toEqual(before);
    expect(Object.values(await rowsOfPerson(pool, B.userId))).toEqual([0, 0, 0]);
  });
});
