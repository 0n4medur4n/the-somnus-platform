import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEST_ACCOUNTS_ENV } from "../../src/modules/mi-sueno/test-account.gate.js";
import {
  buildApp,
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
 * ADR 0034 test 10, the wellness half: the service refuses, on its own, a
 * request for anyone not on the test-account list, whatever the edge did; an
 * empty or missing list refuses everyone; a malformed list refuses everyone
 * and logs one line that names the variable and nothing from its value (C9).
 *
 * ADR 0034 test 11, the service half: the list holds only opaque ids (an email
 * makes it malformed), and a listed account's erase removes its rows. Erase is
 * not gated: an account taken off the list can still be erased.
 */

const LISTED = userId();
const OTHER = userId();
let pool: Pool;

beforeAll(async () => {
  ({ pool } = await openDatabase());
});

afterAll(async () => {
  await pool.end();
});

async function refusedEverywhere(h: Harness, actor: string): Promise<void> {
  const device = newDevice();
  const write = await sync(h.app, actor, device, [item(1)]);
  expect(write.statusCode).toBe(404);
  expect(write.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
  const read = await state(h.app, actor, device.deviceId);
  expect(read.statusCode).toBe(404);
  expect(await rowsOfPerson(pool, actor)).toEqual({
    devices: 0,
    idempotency_records: 0,
    person_sequences: 0,
  });
}

describe("off except for listed test accounts, on the service (ADR 0034 §8, test 10)", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await buildApp({ testAccounts: LISTED, kinds: ["test.probe"] });
  });
  afterAll(async () => h.close());

  it("a listed account syncs and reads", async () => {
    const device = newDevice();
    expect((await sync(h.app, LISTED, device, [item(1)])).statusCode).toBe(200);
    expect((await state(h.app, LISTED, device.deviceId)).statusCode).toBe(200);
  });

  it("a non-listed account is refused on every gated route and nothing is stored", async () => {
    await refusedEverywhere(h, OTHER);
  });

  it("a listed account's erase removes its rows (test 11)", async () => {
    await sync(h.app, LISTED, newDevice(), [item(1)]);
    expect((await erase(h.app, LISTED)).statusCode).toBe(200);
    expect(Object.values(await rowsOfPerson(pool, LISTED))).toEqual([0, 0, 0]);
  });

  it("erase is not gated: a non-listed account can still be erased", async () => {
    const response = await erase(h.app, OTHER);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ erased: true });
  });
});

describe.each([
  ["missing", undefined],
  ["empty", ""],
  ["off", "off"],
])("a %s list is off for everyone", (_name, value) => {
  let h: Harness;
  beforeAll(async () => {
    h = await buildApp({ testAccounts: value, kinds: ["test.probe"] });
  });
  afterAll(async () => h.close());

  it("refuses an account that would otherwise be listed", async () => {
    await refusedEverywhere(h, LISTED);
  });

  it("logs nothing about the list", () => {
    expect(h.lines.filter((l) => l.includes(TEST_ACCOUNTS_ENV))).toEqual([]);
  });
});

describe("a malformed list (owner decision C9; ADR 0034 test 11)", () => {
  const EMAIL = "someone.listed@example.com";
  let h: Harness;
  beforeAll(async () => {
    // A real id next to an email: the whole value is invalid, the id included.
    h = await buildApp({ testAccounts: `${LISTED},${EMAIL}`, kinds: ["test.probe"] });
  });
  afterAll(async () => h.close());

  it("is off for everyone, the valid id included", async () => {
    await refusedEverywhere(h, LISTED);
  });

  it("logs one error line naming the variable and no value from it", () => {
    const about = h.lines.filter((l) => l.includes(TEST_ACCOUNTS_ENV));
    expect(about).toHaveLength(1);
    expect(JSON.parse(about[0] ?? "{}")).toMatchObject({ level: "error" });
    const all = h.lines.join("\n");
    expect(all).not.toContain(EMAIL);
    expect(all).not.toContain("example.com");
    expect(all).not.toContain(LISTED);
  });
});
