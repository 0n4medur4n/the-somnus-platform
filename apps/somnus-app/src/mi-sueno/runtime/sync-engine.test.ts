import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wipeMiSuenoDevice } from "../entry.js";
import { MI_SUENO_DB_NAME, ownerHashOf } from "../shared.js";
import {
  databaseNames,
  FakeLockManager,
  FakeServer,
  fail,
  freshIndexedDB,
  hangForever,
  hangUntilAborted,
  httpError,
  ManualClock,
  until,
} from "../testing/fakes.js";
import { MalformedResponse } from "./client.js";
import { createSyncLock, type LockManagerLike, type SyncLock } from "./lock.js";
import {
  BACKOFF_MAX_MS,
  BACKOFF_MIN_MS,
  backoffDelay,
  LOCK_RETRY_MS,
  REQUEST_TIMEOUT_MS,
  SyncEngine,
} from "./sync-engine.js";
import { openVault, type Vault } from "./vault.js";

const KINDS = new Set(["diary.entry", "other.kind", "Bad"]);

let clock: ManualClock;
let server: FakeServer;
let ownerHash: string;
const opened: Vault[] = [];
const engines: SyncEngine[] = [];

type Tab = { vault: Vault; engine: SyncEngine; events: EventTarget };

async function tab(
  options: { locks?: LockManagerLike; lock?: SyncLock; wipe?: () => Promise<unknown> } = {},
): Promise<Tab> {
  const vault = await openVault({ ownerHash, writeKinds: KINDS });
  opened.push(vault);
  const events = new EventTarget();
  const engine = new SyncEngine({
    vault,
    transport: server,
    lock:
      options.lock ??
      createSyncLock(vault, {
        locks: options.locks,
        now: clock.now,
        holder: crypto.randomUUID(),
      }),
    wipe: options.wipe ?? (() => wipeMiSuenoDevice({ waitMs: 1_000 })),
    scheduler: clock,
    random: () => 0.5,
    events,
  });
  engines.push(engine);
  return { vault, engine, events };
}

async function fill(vault: Vault, count: number, kind = "diary.entry"): Promise<string[]> {
  const keys: string[] = [];
  for (let n = 0; n < count; n += 1) keys.push((await vault.enqueue(kind, { n })).idempotencyKey);
  return keys;
}

/** Fire due timers, then let the run they started finish. */
async function advance(engine: SyncEngine, ms: number): Promise<void> {
  clock.advance(ms);
  await engine.settled();
}

beforeEach(async () => {
  freshIndexedDB();
  clock = new ManualClock();
  server = new FakeServer();
  ownerHash = await ownerHashOf("user-1");
});

afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
  for (const vault of opened.splice(0)) vault.close();
});

describe("backoff", () => {
  it("starts near 2 s, doubles, is capped at 5 min and is never below 1 s", () => {
    expect(backoffDelay(0, 0)).toBe(BACKOFF_MIN_MS);
    expect(backoffDelay(0, 0.999)).toBeLessThanOrEqual(2_000);
    expect(backoffDelay(1, 0.5)).toBe(3_000);
    expect(backoffDelay(2, 0.5)).toBe(6_000);
    for (let attempt = 0; attempt < 2_000; attempt += 1) {
      for (const random of [0, 0.5, 0.999]) {
        const delay = backoffDelay(attempt, random);
        expect(delay).toBeGreaterThanOrEqual(BACKOFF_MIN_MS);
        expect(delay).toBeLessThanOrEqual(BACKOFF_MAX_MS);
      }
    }
    expect(BACKOFF_MAX_MS).toBe(300_000);
    expect(backoffDelay(50, 0.999)).toBeGreaterThan(299_000);
    expect(backoffDelay(50, 0)).toBe(BACKOFF_MAX_MS / 2);
  });
});

describe("sending the outbox", () => {
  it("sends items oldest first with the device's id, secret and numbers, then drops them", async () => {
    const { vault, engine } = await tab();
    const keys = await fill(vault, 3);
    await engine.start();
    expect(server.syncCalls).toBe(1);
    const device = await vault.device();
    const [request] = server.requests;
    expect(request?.deviceId).toBe(device.deviceId);
    expect(request?.deviceSecret).toBe(device.deviceSecret);
    expect(request?.items.map((item) => [item.idempotencyKey, item.deviceSeq])).toEqual([
      [keys[0], 1],
      [keys[1], 2],
      [keys[2], 3],
    ]);
    expect(request?.items.every((item) => item.deviceId === device.deviceId)).toBe(true);
    expect(await engine.unsavedCount()).toBe(0);
    expect(engine.state).toEqual({ phase: "idle" });
    expect(await vault.isRegistered()).toBe(true);
  });

  it("sends at most 50 items a call", async () => {
    const { vault, engine } = await tab();
    await fill(vault, 120);
    await engine.start();
    expect(server.requests.map((request) => request.items.length)).toEqual([50, 50, 20]);
    expect(await engine.unsavedCount()).toBe(0);
  });

  it("carries basedOnFlagVersion when the write has one", async () => {
    const { engine } = await tab();
    await engine.write("diary.entry", { n: 1 }, 4);
    await engine.settled();
    expect(server.received[0]?.basedOnFlagVersion).toBe(4);
  });

  it("sends a write as soon as it is queued", async () => {
    const { engine } = await tab();
    const { idempotencyKey } = await engine.write("diary.entry", { n: 1 });
    await engine.settled();
    expect(server.received.map((item) => item.idempotencyKey)).toEqual([idempotencyKey]);
  });

  it("drops an item refused for good (UNKNOWN_KIND), and the device is registered anyway", async () => {
    const { vault, engine } = await tab();
    await fill(vault, 2, "other.kind");
    await engine.start();
    expect(await engine.unsavedCount()).toBe(0);
    expect(await vault.isRegistered()).toBe(true);
  });

  it("drops an item refused as INVALID_PAYLOAD", async () => {
    const { vault, engine } = await tab();
    const [key] = await fill(vault, 1);
    server.script.push(async () => ({
      results: [{ idempotencyKey: key ?? "", outcome: "refused", code: "INVALID_PAYLOAD" }],
      deviceHighWater: 1,
    }));
    await engine.start();
    expect(await engine.unsavedCount()).toBe(0);
  });

  it("keeps an item refused with SEQUENCE_GAP and waits longer each time (P3)", async () => {
    const { vault, engine } = await tab();
    await fill(vault, 2);
    await vault.remove([1]); // the service will never see number 1
    await engine.start();
    expect(await engine.unsavedCount()).toBe(1);
    expect(engine.state.phase).toBe("waiting");
    const delays: number[] = [];
    for (let n = 0; n < 6; n += 1) {
      const wait = clock.nextIn ?? 0;
      delays.push(wait);
      await advance(engine, wait);
    }
    expect(server.syncCalls).toBe(7);
    expect(delays).toEqual([...delays].sort((a, b) => a - b));
    expect(delays[5]).toBeGreaterThan(delays[0] ?? 0);
    expect(await engine.unsavedCount()).toBe(1);
  });

  it("keeps an item the service did not answer for", async () => {
    const { vault, engine } = await tab();
    const [first, second] = await fill(vault, 2);
    server.omit.add(second ?? "");
    await engine.start();
    expect(await engine.unsavedCount()).toBe(1);
    expect((await vault.peek(50))[0]?.idempotencyKey).toBe(second);
    expect(first).toBeDefined();
    expect(engine.state.phase).toBe("waiting");
  });

  it("stops as a defect, keeping the outbox, when its own request breaks the contract", async () => {
    const { vault, engine } = await tab();
    await fill(vault, 1, "Bad");
    await engine.start();
    expect(server.syncCalls).toBe(0);
    expect(engine.state).toEqual({ phase: "stopped", reason: "defect" });
    expect(await engine.unsavedCount()).toBe(1);
  });

  it("does nothing until started", async () => {
    const { vault } = await tab();
    await fill(vault, 1);
    expect(server.syncCalls).toBe(0);
    expect(clock.pending).toBe(0);
  });
});

describe("failures that stop the engine and keep the outbox", () => {
  it.each([
    [404, "off"],
    [412, "consent"],
    [400, "defect"],
    [403, "defect"],
  ] as const)("%i stops it (%s): no retry, no timer, the outbox stays", async (status, reason) => {
    const { vault, engine } = await tab();
    await fill(vault, 2);
    server.script.push(fail(httpError(status)));
    await engine.start();
    expect(engine.state).toEqual({ phase: "stopped", reason });
    expect(clock.pending).toBe(0);
    await engine.kick();
    clock.advance(3_600_000);
    expect(server.syncCalls).toBe(1);
    expect(await engine.unsavedCount()).toBe(2);
  });
});

describe("failures that pass (addition C, h2)", () => {
  it.each([
    ["429", httpError(429)],
    ["503", httpError(503)],
    ["502", httpError(502, "UPSTREAM_UNAVAILABLE")],
    ["no network", new TypeError("Failed to fetch")],
    ["a malformed answer", new MalformedResponse()],
  ])("%s: waits, then sends the same items again", async (_label, error) => {
    const { vault, engine } = await tab();
    const keys = await fill(vault, 2);
    server.script.push(fail(error));
    await engine.start();
    expect(engine.state).toEqual({ phase: "waiting", delayMs: backoffDelay(0, 0.5) });
    expect(await engine.unsavedCount()).toBe(2);
    await advance(engine, backoffDelay(0, 0.5));
    expect(server.requests[0]?.items.map((item) => item.idempotencyKey)).toEqual(keys);
    expect(await engine.unsavedCount()).toBe(0);
    expect(engine.state).toEqual({ phase: "idle" });
  });

  it("an unexpected error in a run also waits instead of failing", async () => {
    const lock: SyncLock = { run: () => Promise.reject(new Error("surprise")) };
    const { engine } = await tab({ lock });
    await engine.start();
    expect(engine.state.phase).toBe("waiting");
  });

  it("a 502 that never ends never spins: one call per wait, waits capped at 5 min", async () => {
    const { vault, engine } = await tab();
    await fill(vault, 1);
    for (let n = 0; n < 100; n += 1) server.script.push(fail(httpError(502)));
    await engine.start();
    const waits: number[] = [];
    let elapsed = 0;
    while (elapsed < 3_600_000) {
      expect(clock.pending).toBe(1); // exactly one timer, never a loop
      const wait = clock.nextIn ?? 0;
      waits.push(wait);
      elapsed += wait;
      await advance(engine, wait);
    }
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(BACKOFF_MIN_MS);
    expect(Math.max(...waits)).toBeLessThanOrEqual(BACKOFF_MAX_MS);
    expect(server.syncCalls).toBe(waits.length + 1);
    expect(server.syncCalls).toBeLessThan(30); // about 20 calls an hour, not thousands
    expect(waits.slice(-3)).toEqual([225_000, 225_000, 225_000]); // capped, with jitter 0.5
    expect(await engine.unsavedCount()).toBe(1);
  });

  it("a write during a wait does not cut it short; coming back online does", async () => {
    const { engine, events } = await tab();
    server.script.push(fail(httpError(503)), fail(httpError(503)));
    await engine.start();
    await engine.write("diary.entry", { n: 1 });
    await engine.settled();
    await advance(engine, clock.nextIn ?? 0);
    expect(server.syncCalls).toBe(2);
    const longer = clock.nextIn;
    await engine.write("diary.entry", { n: 2 });
    await engine.settled();
    expect(server.syncCalls).toBe(2);
    expect(clock.nextIn).toBe(longer);
    events.dispatchEvent(new Event("online"));
    await engine.settled();
    expect(server.syncCalls).toBe(3);
    expect(clock.pending).toBe(0);
    expect(await engine.unsavedCount()).toBe(0);
  });

  it("ignores 'online' when it is not waiting", async () => {
    const { engine, events } = await tab();
    await engine.start();
    events.dispatchEvent(new Event("online"));
    await engine.settled();
    expect(server.syncCalls).toBe(0);
  });
});

describe("the 30 s request timeout (addition C)", () => {
  it("is 30 s, not less", () => {
    expect(REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  it("aborts at 30 s, not before; the abort is not an answer: the same item is sent again", async () => {
    const { vault, engine } = await tab();
    const [key] = await fill(vault, 1);
    const seen: { signal?: AbortSignal } = {};
    server.script.push(hangUntilAborted(seen));
    const run = engine.start();
    await until(() => seen.signal !== undefined);
    clock.advance(15_000);
    expect(seen.signal?.aborted).toBe(false);
    clock.advance(REQUEST_TIMEOUT_MS - 15_000 - 1);
    expect(seen.signal?.aborted).toBe(false);
    expect(engine.state.phase).toBe("running");
    clock.advance(1);
    await run;
    expect(seen.signal?.aborted).toBe(true);
    expect(engine.state.phase).toBe("waiting");
    expect(await engine.unsavedCount()).toBe(1);

    await advance(engine, clock.nextIn ?? 0);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.items.map((item) => [item.idempotencyKey, item.deviceSeq])).toEqual([
      [key, 1],
    ]);
    expect(await engine.unsavedCount()).toBe(0);
  });

  it("is replayed, not applied twice, when the service had applied it before the timeout", async () => {
    const { vault, engine } = await tab();
    const [key] = await fill(vault, 1);
    // The service applies the item, but the answer is lost to the timeout.
    server.script.push(async (_signal, request) => {
      expect(server.apply(request).results[0]?.outcome).toBe("applied");
      return new Promise(() => undefined);
    });
    const run = engine.start();
    await until(() => server.devices.size === 1);
    clock.advance(REQUEST_TIMEOUT_MS);
    await run;
    expect(await engine.unsavedCount()).toBe(1);
    await advance(engine, clock.nextIn ?? 0);
    expect(server.received.map((item) => item.idempotencyKey)).toEqual([key, key]);
    expect(await engine.unsavedCount()).toBe(0);
    expect(server.devices.values().next().value?.highWater).toBe(1);
  });

  it("still gives up at 30 s when the call ignores the signal", async () => {
    const { vault, engine } = await tab();
    await fill(vault, 1);
    server.script.push(hangForever());
    const run = engine.start();
    await until(() => server.syncCalls === 1);
    clock.advance(REQUEST_TIMEOUT_MS);
    await run;
    expect(engine.state.phase).toBe("waiting");
    expect(await engine.unsavedCount()).toBe(1);
  });
});

describe("no session (decision h1)", () => {
  it("a device that never synced keeps everything and asks nothing", async () => {
    const { vault, engine } = await tab();
    await fill(vault, 2);
    server.script.push(fail(httpError(401)));
    await engine.start();
    expect(engine.state).toEqual({ phase: "stopped", reason: "unauthenticated" });
    expect(server.statusCalls).toBe(0);
    expect(await engine.unsavedCount()).toBe(2);
    expect(await databaseNames()).toContain(MI_SUENO_DB_NAME);
  });

  it("a registered device the service still knows keeps everything", async () => {
    const { vault, engine } = await tab();
    await fill(vault, 1);
    await engine.start();
    await fill(vault, 2);
    server.script.push(fail(httpError(401)));
    await engine.kick();
    expect(server.statusCalls).toBe(1);
    expect(engine.state).toEqual({ phase: "stopped", reason: "unauthenticated" });
    expect(await engine.unsavedCount()).toBe(2);
  });

  it("a registered device the service no longer knows is wiped", async () => {
    const { vault, engine } = await tab();
    await fill(vault, 1);
    await engine.start();
    await fill(vault, 2);
    server.devices.clear(); // the account (and the device) were erased elsewhere
    server.script.push(fail(httpError(401)));
    await engine.kick();
    expect(server.statusCalls).toBe(1);
    expect(engine.state).toEqual({ phase: "stopped", reason: "wiped" });
    expect(await databaseNames()).not.toContain(MI_SUENO_DB_NAME);
  });

  it("asks once, and keeps everything when the answer does not come", async () => {
    const { vault, engine } = await tab();
    await fill(vault, 1);
    await engine.start();
    await fill(vault, 1);
    server.statusAnswer = httpError(503);
    server.script.push(fail(httpError(401)));
    await engine.kick();
    expect(server.statusCalls).toBe(1);
    expect(engine.state).toEqual({ phase: "stopped", reason: "unauthenticated" });
    expect(await engine.unsavedCount()).toBe(1);
    await engine.kick();
    expect(server.statusCalls).toBe(1);
  });

  it("stays stopped even if the wipe itself fails", async () => {
    const wipe = vi.fn().mockRejectedValue(new Error("no"));
    const { vault, engine } = await tab({ wipe });
    await fill(vault, 1);
    await engine.start();
    await fill(vault, 1);
    server.statusAnswer = { status: "unknown" };
    server.script.push(fail(httpError(401)));
    await engine.kick();
    expect(wipe).toHaveBeenCalledTimes(1);
    expect(engine.state).toEqual({ phase: "stopped", reason: "wiped" });
    expect(vault.closed).toBe(true);
  });
});

describe("the vault going away", () => {
  it("stops when the vault is wiped by sign-out in another tab", async () => {
    const { vault, engine } = await tab();
    await fill(vault, 1);
    expect(await wipeMiSuenoDevice({ waitMs: 1_000 })).toBe("deleted");
    await engine.start();
    expect(engine.state).toEqual({ phase: "stopped", reason: "closed" });
    expect(server.syncCalls).toBe(0);
  });

  it("stops when a record cannot be read", async () => {
    const { vault, engine } = await tab();
    await fill(vault, 1);
    vi.spyOn(vault, "peek").mockRejectedValueOnce(
      new (await import("./vault.js")).VaultCorrupt("outbox"),
    );
    await engine.start();
    expect(engine.state).toEqual({ phase: "stopped", reason: "corrupt" });
  });
});

describe("one run at a time", () => {
  it("in one tab: a kick during a run joins it, and writes made meanwhile go in a second pass", async () => {
    const { vault, engine } = await tab();
    await fill(vault, 1);
    const first = engine.start();
    const joined = engine.kick();
    await engine.write("diary.entry", { late: true });
    await Promise.all([first, joined]);
    await engine.settled();
    expect(server.maxInFlight).toBe(1);
    expect(server.received).toHaveLength(2);
    expect(await engine.unsavedCount()).toBe(0);
  });

  it("stops for good on dispose: no listener, no timer, no call", async () => {
    const { vault, engine, events } = await tab();
    server.script.push(fail(httpError(503)));
    await fill(vault, 1);
    await engine.start();
    expect(clock.pending).toBe(1);
    engine.dispose();
    expect(clock.pending).toBe(0);
    events.dispatchEvent(new Event("online"));
    await engine.kick();
    await engine.start();
    expect(server.syncCalls).toBe(1);
    expect(engine.state).toEqual({ phase: "stopped", reason: "disposed" });
  });

  it("stops between batches when disposed during a run", async () => {
    const { vault, engine } = await tab();
    await fill(vault, 60);
    const seen: { signal?: AbortSignal } = {};
    server.script.push(async (signal) => {
      engine.dispose();
      seen.signal = signal;
      return {
        results: (await vault.peek(50)).map((item) => ({
          idempotencyKey: item.idempotencyKey,
          outcome: "applied" as const,
        })),
        deviceHighWater: 50,
      };
    });
    await engine.start();
    expect(server.syncCalls).toBe(1);
    expect(engine.state).toEqual({ phase: "stopped", reason: "disposed" });
  });
});

describe("the device secret stays in the vault", () => {
  it("is never written to Web Storage or to the console", async () => {
    const levels = ["log", "info", "warn", "error", "debug"] as const;
    const logs = levels.map((level) => vi.spyOn(console, level));
    localStorage.clear();
    sessionStorage.clear();
    const { vault, engine } = await tab();
    await fill(vault, 3);
    await engine.start();
    server.script.push(fail(httpError(401)));
    await fill(vault, 1);
    await engine.kick();
    expect(server.syncCalls).toBe(2);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe("defaults", () => {
  it("uses the real timers and Math.random when none are given, and no event source", async () => {
    const vault = await openVault({ ownerHash, writeKinds: KINDS });
    opened.push(vault);
    const setSpy = vi.spyOn(globalThis, "setTimeout");
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    const randomSpy = vi.spyOn(Math, "random");
    server.script.push(fail(httpError(503)));
    const engine = new SyncEngine({
      vault,
      transport: server,
      lock: createSyncLock(vault, { locks: undefined, now: Date.now, holder: "solo" }),
      wipe: async () => undefined,
    });
    engines.push(engine);
    await vault.enqueue("diary.entry", { n: 1 });
    await engine.start();
    expect(engine.state.phase).toBe("waiting");
    expect(randomSpy).toHaveBeenCalled();
    expect(setSpy).toHaveBeenCalled();
    engine.dispose();
    expect(clearSpy).toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe("two tabs on one device (addition A)", () => {
  async function twoTabsSendEverythingOnce(locks?: LockManagerLike): Promise<void> {
    const a = await tab(locks === undefined ? {} : { locks });
    const b = await tab(locks === undefined ? {} : { locks });
    const writes: Promise<unknown>[] = [];
    for (let n = 0; n < 40; n += 1) {
      writes.push((n % 2 === 0 ? a : b).engine.write("diary.entry", { n }));
    }
    await Promise.all(writes);
    await Promise.all([a.engine.start(), b.engine.start(), a.engine.kick(), b.engine.kick()]);
    for (let turn = 0; turn < 10 && (clock.pending > 0 || server.inFlight > 0); turn += 1) {
      clock.advance(LOCK_RETRY_MS);
      await Promise.all([a.engine.settled(), b.engine.settled()]);
    }
    const keys = server.received.map((item) => item.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length); // nothing sent twice
    expect(keys).toHaveLength(40); // nothing left behind
    expect(server.received.map((item) => item.deviceSeq)).toEqual(
      Array.from({ length: 40 }, (_, n) => n + 1),
    );
    expect(server.maxInFlight).toBe(1);
    expect(await a.engine.unsavedCount()).toBe(0);
    expect(server.devices.size).toBe(1); // one device, one secret
  }

  it("with Web Locks: one runner, every item sent exactly once, numbers 1..n", async () => {
    await twoTabsSendEverythingOnce(new FakeLockManager());
  });

  it("without Web Locks (lease): one runner, every item sent exactly once, numbers 1..n", async () => {
    await twoTabsSendEverythingOnce();
  });

  it.each([
    ["with Web Locks", () => new FakeLockManager()],
    ["without Web Locks (lease)", () => undefined],
  ])(
    "%s: while one tab is sending, the other sends nothing and looks again later",
    async (_label, makeLocks) => {
      const locks = makeLocks();
      const a = await tab(locks === undefined ? {} : { locks });
      const b = await tab(locks === undefined ? {} : { locks });
      await fill(a.vault, 5);
      server.script.push(hangUntilAborted());
      const runA = a.engine.start();
      await until(() => server.syncCalls === 1);
      await b.engine.start();
      expect(server.syncCalls).toBe(1); // b did not send the same five items
      expect(b.engine.state).toEqual({ phase: "waiting", delayMs: LOCK_RETRY_MS });
      clock.advance(REQUEST_TIMEOUT_MS);
      await runA;
      expect(a.engine.state.phase).toBe("waiting");
    },
  );
});
