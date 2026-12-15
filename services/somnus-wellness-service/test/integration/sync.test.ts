import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { personScope } from "../../src/domain/person-scope.js";
import { IdempotencyRepository } from "../../src/infrastructure/db/repositories/idempotency.repository.js";
import type { WellnessDb } from "../../src/infrastructure/db/wellness-db.client.js";
import {
  buildApp,
  type Harness,
  item,
  newDevice,
  openDatabase,
  rowsOfPerson,
  state,
  sync,
  userId,
} from "./support/harness.js";

/**
 * ADR 0036 test 4: idempotent sync. The same item twice has one effect and
 * answers `replayed`; a gap in deviceSeq is refused; an item below the
 * high-water mark whose key was already dropped answers `replayed`. Plus the
 * edges of the one write path: the 1,000-key window, unknown kinds, invalid
 * payloads, and device authentication.
 */

const A = userId();
const B = userId();
let h: Harness;
let pool: Pool;
let db: WellnessDb;

const results = (response: { json(): unknown }) =>
  (response.json() as { results: Array<{ outcome: string; code?: string }> }).results.map((r) =>
    r.code ? `${r.outcome}:${r.code}` : r.outcome,
  );

beforeAll(async () => {
  ({ pool, db } = await openDatabase());
  h = await buildApp({ testAccounts: `${A},${B}`, kinds: ["test.probe"] });
});

afterAll(async () => {
  await h.close();
  await pool.end();
});

describe("idempotent sync (ADR 0036 §2, test 4)", () => {
  it("the same item twice has one effect and answers replayed", async () => {
    const device = newDevice();
    const first = item(1);
    const before = h.applied.length;

    const once = await sync(h.app, A, device, [first]);
    expect(once.statusCode).toBe(200);
    expect(results(once)).toEqual(["applied"]);

    const twice = await sync(h.app, A, device, [first]);
    expect(twice.statusCode).toBe(200);
    expect(results(twice)).toEqual(["replayed"]);
    expect(h.applied.length - before).toBe(1);
  });

  it("a known key sent again at the next number has no second effect", async () => {
    const device = newDevice();
    const first = item(1);
    await sync(h.app, A, device, [first]);
    const before = h.applied.length;
    // A device that lost its counter and renumbers the same write.
    const renumbered = { ...first, deviceSeq: 2 };
    expect(results(await sync(h.app, A, device, [renumbered]))).toEqual(["replayed"]);
    expect(h.applied.length).toBe(before);
    expect((await state(h.app, A, device.deviceId)).json()).toEqual({ deviceHighWater: 2 });
  });

  it("a gap in deviceSeq is refused and nothing after it applies", async () => {
    const device = newDevice();
    const response = await sync(h.app, A, device, [item(1), item(3), item(4)]);
    expect(results(response)).toEqual(["applied", "refused:SEQUENCE_GAP", "refused:SEQUENCE_GAP"]);
    expect((response.json() as { deviceHighWater: number }).deviceHighWater).toBe(1);
    // Once the missing item arrives, the queue goes through.
    expect(results(await sync(h.app, A, device, [item(2), item(3)]))).toEqual([
      "applied",
      "applied",
    ]);
  });

  it("an item below the high-water mark whose key was dropped answers replayed", async () => {
    const device = newDevice();
    const first = item(1);
    await sync(h.app, A, device, [first, item(2)]);
    const scope = personScope(A);
    if (!scope) throw new Error("bad fixture");
    // Drop the key, as the 1,000-key window will.
    await new IdempotencyRepository(db).dropThrough(scope, device.deviceId, 1);
    expect(
      await new IdempotencyRepository(db).has(scope, device.deviceId, first.idempotencyKey),
    ).toBe(false);
    const before = h.applied.length;
    expect(results(await sync(h.app, A, device, [first]))).toEqual(["replayed"]);
    expect(h.applied.length).toBe(before);
  });

  it("keeps at most the last 1,000 keys per device; older replays use the high-water mark", async () => {
    const device = newDevice();
    let seq = 0;
    const firstBatch: ReturnType<typeof item>[] = [];
    for (let call = 0; call < 21; call++) {
      const batch = Array.from({ length: 50 }, () => item(++seq));
      if (call === 0) firstBatch.push(...batch);
      const response = await sync(h.app, A, device, batch);
      expect(response.statusCode).toBe(200);
    }
    expect(seq).toBe(1050);
    const scope = personScope(A);
    if (!scope) throw new Error("bad fixture");
    expect(await new IdempotencyRepository(db).count(scope, device.deviceId)).toBe(1000);
    const before = h.applied.length;
    expect(results(await sync(h.app, A, device, firstBatch.slice(0, 3)))).toEqual([
      "replayed",
      "replayed",
      "replayed",
    ]);
    expect(h.applied.length).toBe(before);
  });

  it("an unknown kind is refused, consumes its number, and leaves no key or position", async () => {
    const device = newDevice();
    const unknown = item(1, "diary.entry");
    const response = await sync(h.app, A, device, [unknown, item(2)]);
    expect(results(response)).toEqual(["refused:UNKNOWN_KIND", "applied"]);
    expect(results(await sync(h.app, A, device, [unknown]))).toEqual(["refused:UNKNOWN_KIND"]);
    const scope = personScope(A);
    if (!scope) throw new Error("bad fixture");
    const keys = (await new IdempotencyRepository(db).list(scope)).map((r) => r.idempotencyKey);
    expect(keys).not.toContain(unknown.idempotencyKey);
  });

  it("a payload that fails its kind's schema is refused", async () => {
    const device = newDevice();
    const bad = { ...item(1), payload: { marker: 7 } };
    expect(results(await sync(h.app, A, device, [bad]))).toEqual(["refused:INVALID_PAYLOAD"]);
  });

  it("a refused item retried gets the same refusal, with no gap and no new error", async () => {
    const device = newDevice();
    const unknown = item(1, "diary.entry");
    const invalid = { ...item(2), payload: { marker: 7 } };
    const first = await sync(h.app, A, device, [unknown, invalid]);
    expect(results(first)).toEqual(["refused:UNKNOWN_KIND", "refused:INVALID_PAYLOAD"]);
    expect((first.json() as { deviceHighWater: number }).deviceHighWater).toBe(2);
    const before = h.applied.length;

    // The same two items again (same keys, numbers already consumed), alone and
    // ahead of the next new item.
    const retry = await sync(h.app, A, device, [unknown, invalid]);
    expect(retry.statusCode).toBe(200);
    expect(results(retry)).toEqual(["refused:UNKNOWN_KIND", "refused:INVALID_PAYLOAD"]);
    expect((retry.json() as { deviceHighWater: number }).deviceHighWater).toBe(2);
    const withNext = await sync(h.app, A, device, [unknown, invalid, item(3)]);
    expect(results(withNext)).toEqual([
      "refused:UNKNOWN_KIND",
      "refused:INVALID_PAYLOAD",
      "applied",
    ]);
    expect(h.applied.length - before).toBe(1);
    expect((await state(h.app, A, device.deviceId)).json()).toEqual({ deviceHighWater: 3 });
  });

  it("a malformed request is a validation error and changes nothing", async () => {
    const device = newDevice();
    const response = await sync(h.app, A, device, [item(2), item(1)]);
    expect(response.statusCode).toBe(400);
    expect((await state(h.app, A, device.deviceId)).json()).toEqual({ deviceHighWater: 0 });
  });
});

describe("device authentication", () => {
  it("registers a device on first use and refuses a wrong secret with 401", async () => {
    const device = newDevice();
    expect((await sync(h.app, A, device, [item(1)])).statusCode).toBe(200);
    const wrong = { ...device, deviceSecret: newDevice().deviceSecret };
    const response = await sync(h.app, A, wrong, [item(2)]);
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: { code: "UNAUTHENTICATED" } });
    expect((await state(h.app, A, device.deviceId)).json()).toEqual({ deviceHighWater: 1 });
  });

  it("refuses another person's device id with the same 401, even with its secret", async () => {
    const device = newDevice();
    await sync(h.app, A, device, [item(1)]);
    const before = h.applied.length;
    const response = await sync(h.app, B, device, [item(2)]);
    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: { code: "UNAUTHENTICATED" } });
    expect(h.applied.length).toBe(before);
  });

  it("an actor id in uppercase is not this person: 401, and nothing is stored", async () => {
    const device = newDevice();
    const response = await sync(h.app, A.toUpperCase(), device, [item(1)]);
    expect(response.statusCode).toBe(401);
    expect(await rowsOfPerson(pool, A.toUpperCase())).toEqual({
      devices: 0,
      idempotency_records: 0,
      person_sequences: 0,
    });
    expect((await state(h.app, A, device.deviceId)).json()).toEqual({ deviceHighWater: 0 });
  });

  it("a device id or key in uppercase is refused before any query: 400", async () => {
    const device = newDevice();
    const upper = { ...device, deviceId: device.deviceId.toUpperCase() };
    expect((await sync(h.app, A, upper, [item(1)])).statusCode).toBe(400);
    const key = { ...item(1), idempotencyKey: item(1).idempotencyKey.toUpperCase() };
    expect((await sync(h.app, A, device, [key])).statusCode).toBe(400);
    expect((await state(h.app, A, device.deviceId.toUpperCase())).statusCode).toBe(400);
    expect((await state(h.app, A, device.deviceId)).json()).toEqual({ deviceHighWater: 0 });
  });

  it("without an actor id there is nobody to act for: 401", async () => {
    const response = await h.app.inject({
      method: "POST",
      url: "/internal/v1/mi-sueno/sync",
      payload: {},
    });
    expect(response.statusCode).toBe(401);
  });
});
