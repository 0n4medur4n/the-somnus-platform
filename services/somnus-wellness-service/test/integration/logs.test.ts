import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildApp,
  type Harness,
  item,
  newDevice,
  openDatabase,
  state,
  sync,
  userId,
} from "./support/harness.js";

/**
 * A sync leaves no kind, payload or identifier in the log, at debug level (the
 * most the service ever writes). And ADR 0036 test 5, log half: two writes of
 * different kinds produce request log lines identical in shape, so a log
 * reader cannot tell one kind from another (a flag change from a diary entry,
 * once those kinds exist; two test kinds stand in for them in B2).
 */

const A = userId();
const MARKER = "payload-marker-7f3a";
let h: Harness;
let pool: Pool;

/** A log line without the fields that differ on every request. */
function shape(line: string): Record<string, unknown> {
  const { time, timestamp, correlationId, ...rest } = JSON.parse(line) as Record<string, unknown>;
  void time;
  void timestamp;
  void correlationId;
  return rest;
}

beforeAll(async () => {
  ({ pool } = await openDatabase());
  h = await buildApp({ testAccounts: A, kinds: ["test.probe", "test.other"] });
});

afterAll(async () => {
  await h.close();
  await pool.end();
});

describe("a sync leaves no kind, payload or identifier in the log", () => {
  it("names no kind, payload, person, device, key or secret, on success and on refusal", async () => {
    const device = newDevice();
    const first = item(1, "test.probe", MARKER);
    const unknown = item(2, "secret.kindname", MARKER);
    const gap = item(9, "test.other", MARKER);
    h.lines.length = 0;
    await sync(h.app, A, device, [first, unknown, gap]);
    await sync(h.app, A, { ...device, deviceSecret: newDevice().deviceSecret }, [item(3)]);
    await state(h.app, A, device.deviceId);

    expect(h.lines.length).toBeGreaterThan(0);
    const all = h.lines.join("\n");
    for (const forbidden of [
      "test.probe",
      "test.other",
      "secret.kindname",
      "kindname",
      MARKER,
      A,
      device.deviceId,
      device.deviceSecret,
      first.idempotencyKey,
      unknown.idempotencyKey,
      gap.idempotencyKey,
    ]) {
      expect(all, forbidden).not.toContain(forbidden);
    }
  });

  it("two writes of different kinds log lines identical in shape (ADR 0036 test 5)", async () => {
    h.lines.length = 0;
    await sync(h.app, A, newDevice(), [item(1, "test.probe", "x")]);
    const probe = h.lines.map(shape);
    h.lines.length = 0;
    await sync(h.app, A, newDevice(), [item(1, "test.other", "y")]);
    const other = h.lines.map(shape);
    expect(probe.length).toBeGreaterThan(0);
    expect(other).toEqual(probe);
  });
});
