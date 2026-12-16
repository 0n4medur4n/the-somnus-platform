import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACTOR_ID_HEADER } from "../../src/modules/mi-sueno/actor.js";
import {
  buildApp,
  deviceStatus,
  erase,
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
 * ADR 0035 test 9 (schema-driven): after erase no row of the person exists in
 * any table of the database, another person's rows are untouched, and a second
 * erase is a no-op. The tables are read from information_schema, so a table
 * added tomorrow is checked without touching this file, and the erase itself
 * reads its tables from the Drizzle schema (WELLNESS_TABLES).
 *
 * ADR 0035 test 17: only the person sees their data. Every route that reads or
 * writes by person, called by B, returns nothing of A's.
 */

const A = userId();
const B = userId();
let h: Harness;
let pool: Pool;

beforeAll(async () => {
  ({ pool } = await openDatabase());
  h = await buildApp({ testAccounts: `${A},${B}`, kinds: ["test.probe"] });
});

afterAll(async () => {
  await h.close();
  await pool.end();
});

describe("deletion complete (ADR 0035 §6, test 9)", () => {
  it("erases the person from every table, leaves the other untouched, and is idempotent", async () => {
    const deviceA = newDevice();
    const deviceB = newDevice();
    await sync(h.app, A, deviceA, [item(1), item(2)]);
    await sync(h.app, A, newDevice(), [item(1)]);
    await sync(h.app, B, deviceB, [item(1)]);

    const beforeA = await rowsOfPerson(pool, A);
    const beforeB = await rowsOfPerson(pool, B);
    // Every table holds something of A, so a skipped table cannot hide.
    for (const [table, n] of Object.entries(beforeA)) expect(n, table).toBeGreaterThan(0);

    const first = await erase(h.app, A);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ erased: true });
    expect(Object.values(await rowsOfPerson(pool, A))).toEqual(Object.values(beforeA).map(() => 0));
    expect(await rowsOfPerson(pool, B)).toEqual(beforeB);

    const second = await erase(h.app, A);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ erased: true });
    expect(await rowsOfPerson(pool, B)).toEqual(beforeB);
  });

  it("after erase the device is unknown, and another person's device is still known", async () => {
    const deviceA = newDevice();
    const deviceB = newDevice();
    await sync(h.app, A, deviceA, [item(1)]);
    await sync(h.app, B, deviceB, [item(1)]);
    expect((await deviceStatus(h.app, deviceA)).json()).toEqual({ status: "known" });
    await erase(h.app, A);
    expect((await deviceStatus(h.app, deviceA)).json()).toEqual({ status: "unknown" });
    expect((await deviceStatus(h.app, deviceB)).json()).toEqual({ status: "known" });
  });

  it("the status route answers unknown for a wrong secret and reveals nothing else", async () => {
    const device = newDevice();
    await sync(h.app, B, device, [item(1)]);
    const response = await deviceStatus(h.app, {
      ...device,
      deviceSecret: newDevice().deviceSecret,
    });
    expect(response.json()).toEqual({ status: "unknown" });
    expect(response.body).not.toContain(B);
  });

  it("answers identically for a wrong secret and for a device that does not exist", async () => {
    const device = newDevice();
    await sync(h.app, B, device, [item(1)]);
    const wrongSecret = await deviceStatus(h.app, {
      ...device,
      deviceSecret: newDevice().deviceSecret,
    });
    const noDevice = await deviceStatus(h.app, newDevice());
    const comparable = (r: typeof wrongSecret) => ({
      status: r.statusCode,
      body: r.body,
      type: r.headers["content-type"],
      length: r.headers["content-length"],
    });
    expect(comparable(wrongSecret)).toEqual(comparable(noDevice));
    expect(noDevice.json()).toEqual({ status: "unknown" });
  });

  it("returns only known or unknown, and nothing else", async () => {
    const device = newDevice();
    await sync(h.app, B, device, [item(1)]);
    for (const asked of [device, newDevice()]) {
      const body = (await deviceStatus(h.app, asked)).json() as Record<string, unknown>;
      expect(Object.keys(body)).toEqual(["status"]);
      expect(["known", "unknown"]).toContain(body["status"]);
    }
  });

  it("a person who was never seen erases with the same answer", async () => {
    const stranger = userId();
    const response = await erase(h.app, stranger);
    expect(response.json()).toEqual({ erased: true });
  });

  it("a listed person with no row at all (never synced, no device, no person_sequences row) erases with 200, twice in a row", async () => {
    // B2 PR 6: the edge erases every listed account in its deletion and turns
    // anything but a success into 502, stopping the deletion. A tester who
    // never opened Mi Sueño must still be deletable, and a retried deletion
    // must not fail on the second erase.
    const neverUsed = userId();
    const listed = await buildApp({ testAccounts: neverUsed, kinds: ["test.probe"] });
    try {
      const before = await rowsOfPerson(pool, neverUsed);
      expect(Object.keys(before)).toContain("person_sequences");
      expect(Object.keys(before)).toContain("devices");
      for (const [table, n] of Object.entries(before)) expect(n, table).toBe(0);

      for (const attempt of ["first", "second"]) {
        const response = await erase(listed.app, neverUsed);
        expect(response.statusCode, attempt).toBe(200);
        expect(response.json(), attempt).toEqual({ erased: true });
        // The erase creates nothing either: no person_sequences row appears.
        expect(await rowsOfPerson(pool, neverUsed), attempt).toEqual(before);
      }
    } finally {
      await listed.close();
    }
  });

  it("erase needs an actor", async () => {
    const response = await h.app.inject({ method: "POST", url: "/internal/v1/mi-sueno/erase" });
    expect(response.statusCode).toBe(401);
  });
});

describe("only the person sees their data (ADR 0035 test 17)", () => {
  it("B's state for A's device is empty, and B cannot write with it", async () => {
    const deviceA = newDevice();
    await sync(h.app, A, deviceA, [item(1), item(2), item(3)]);
    expect((await state(h.app, A, deviceA.deviceId)).json()).toEqual({ deviceHighWater: 3 });
    const read = await state(h.app, B, deviceA.deviceId);
    expect(read.statusCode).toBe(200);
    expect(read.json()).toEqual({ deviceHighWater: 0 });
    expect((await sync(h.app, B, deviceA, [item(4)])).statusCode).toBe(401);
    expect((await state(h.app, A, deviceA.deviceId)).json()).toEqual({ deviceHighWater: 3 });
  });

  it("B's erase leaves A's rows", async () => {
    await sync(h.app, A, newDevice(), [item(1)]);
    const beforeA = await rowsOfPerson(pool, A);
    await erase(h.app, B);
    expect(await rowsOfPerson(pool, A)).toEqual(beforeA);
  });

  it("the person comes only from the actor header, never from the body", async () => {
    const device = newDevice();
    const response = await h.app.inject({
      method: "POST",
      url: "/internal/v1/mi-sueno/sync",
      headers: { [ACTOR_ID_HEADER]: A },
      payload: { userId: B, ...device, items: [{ ...item(1), deviceId: device.deviceId }] },
    });
    // The contract is strict: a person field in the body is refused outright.
    expect(response.statusCode).toBe(400);
  });
});
