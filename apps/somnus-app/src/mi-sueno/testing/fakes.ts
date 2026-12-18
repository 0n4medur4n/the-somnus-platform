/**
 * Test doubles for the Mi Sueño runtime. Test-only: nothing outside the
 * test files imports this folder, and coverage leaves it out.
 */
import type {
  MiSuenoDeviceStatusRequest,
  MiSuenoDeviceStatusResponse,
  MiSuenoSyncItem,
  MiSuenoSyncItemResult,
  MiSuenoSyncRequest,
  MiSuenoSyncResponse,
} from "@somnus/api-contracts";
import { IDBFactory } from "fake-indexeddb";
import { ApiRequestError } from "../../lib/api.js";
import type { MiSuenoTransport } from "../runtime/client.js";
import type { LockManagerLike } from "../runtime/lock.js";
import type { Scheduler } from "../runtime/sync-engine.js";

/** A new, empty IndexedDB for this test. */
export function freshIndexedDB(): IDBFactory {
  const factory = new IDBFactory();
  globalThis.indexedDB = factory;
  return factory;
}

/** Names of the databases that exist right now. */
export async function databaseNames(): Promise<string[]> {
  const list = await globalThis.indexedDB.databases();
  return list.map((entry) => entry.name ?? "");
}

/** Let pending IndexedDB work and promise callbacks run. */
export function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Bytes as one character each, to search ciphertext for plain text. */
export function latin1(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes), (byte) => String.fromCharCode(byte)).join("");
}

/** Wait (in real time) until `condition` holds; fail after `limit` turns. */
export async function until(condition: () => boolean, limit = 2_000): Promise<void> {
  for (let turn = 0; turn < limit; turn += 1) {
    if (condition()) return;
    await tick();
  }
  throw new Error("condition never held");
}

type Timer = { id: number; at: number; callback: () => void };

/** A clock that moves only when told to. Also the engine's scheduler. */
export class ManualClock implements Scheduler {
  #now = 1_000_000;
  #next = 1;
  #timers: Timer[] = [];

  readonly now = (): number => this.#now;

  setTimeout(callback: () => void, ms: number): unknown {
    const timer = { id: this.#next++, at: this.#now + ms, callback };
    this.#timers.push(timer);
    return timer.id;
  }

  clearTimeout(handle: unknown): void {
    this.#timers = this.#timers.filter((timer) => timer.id !== handle);
  }

  /** Timers not yet fired. */
  get pending(): number {
    return this.#timers.length;
  }

  /** Delay until the next timer, or undefined when none is set. */
  get nextIn(): number | undefined {
    const next = [...this.#timers].sort((a, b) => a.at - b.at)[0];
    return next === undefined ? undefined : next.at - this.#now;
  }

  /** Move time forward, firing every timer that comes due, in order. */
  advance(ms: number): void {
    const target = this.#now + ms;
    for (;;) {
      const due = [...this.#timers].sort((a, b) => a.at - b.at)[0];
      if (due === undefined || due.at > target) break;
      this.#timers = this.#timers.filter((timer) => timer !== due);
      this.#now = due.at;
      due.callback();
    }
    this.#now = target;
  }
}

/** A call that fails as the edge would. */
export function httpError(status: number, code = "ERROR"): ApiRequestError {
  return new ApiRequestError(status, code, `status ${status}`);
}

type Step = (signal: AbortSignal, request: MiSuenoSyncRequest) => Promise<MiSuenoSyncResponse>;

/** Fails once with `error`. */
export function fail(error: unknown): Step {
  return () => Promise.reject(error);
}

/** Never answers; rejects only when the signal aborts, as fetch does. */
export function hangUntilAborted(seen?: { signal?: AbortSignal }): Step {
  return (signal) =>
    new Promise((_resolve, reject) => {
      if (seen !== undefined) seen.signal = signal;
      signal.addEventListener("abort", () =>
        reject(new DOMException("The operation was aborted.", "AbortError")),
      );
    });
}

/** Never answers and ignores the signal. */
export function hangForever(): Step {
  return () => new Promise(() => undefined);
}

type DeviceState = { secret: string; highWater: number };

/**
 * The service's sync rules, enough for the engine: trust on first use, a
 * secret check, the sequence rules of ADR 0036 §2 (refused items consume
 * their number; a gap is refused and waits), and a kind list.
 */
export class FakeServer implements MiSuenoTransport {
  readonly devices = new Map<string, DeviceState>();
  /** Every item that reached `sync`, in arrival order. */
  readonly received: MiSuenoSyncItem[] = [];
  readonly requests: MiSuenoSyncRequest[] = [];
  acceptedKinds = new Set<string>(["diary.entry"]);
  /** Consumed one per sync call, before the normal answer. */
  readonly script: Step[] = [];
  syncCalls = 0;
  statusCalls = 0;
  statusAnswer: MiSuenoDeviceStatusResponse | Error | undefined;
  /** Drop the answer for these keys (a defective service). */
  readonly omit = new Set<string>();
  /** Calls in flight right now, and the most seen at once. */
  inFlight = 0;
  maxInFlight = 0;

  async sync(request: MiSuenoSyncRequest, signal: AbortSignal): Promise<MiSuenoSyncResponse> {
    this.syncCalls += 1;
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    try {
      const step = this.script.shift();
      if (step !== undefined) return await step(signal, request);
      await tick();
      return this.apply(request);
    } finally {
      this.inFlight -= 1;
    }
  }

  /** What the service does with a request (also usable from a scripted step). */
  apply(request: MiSuenoSyncRequest): MiSuenoSyncResponse {
    this.requests.push(request);
    let device = this.devices.get(request.deviceId);
    if (device === undefined) {
      device = { secret: request.deviceSecret, highWater: 0 };
      this.devices.set(request.deviceId, device);
    } else if (device.secret !== request.deviceSecret) {
      // Wellness answers 401; the edge turns that into 502.
      throw httpError(502, "UPSTREAM_UNAVAILABLE");
    }
    const results: MiSuenoSyncItemResult[] = [];
    for (const item of request.items) {
      this.received.push(item);
      const key = item.idempotencyKey;
      let result: MiSuenoSyncItemResult;
      if (item.deviceSeq <= device.highWater) {
        result = { idempotencyKey: key, outcome: "replayed" };
      } else if (item.deviceSeq > device.highWater + 1) {
        result = { idempotencyKey: key, outcome: "refused", code: "SEQUENCE_GAP" };
      } else {
        device.highWater = item.deviceSeq;
        result = this.acceptedKinds.has(item.kind)
          ? { idempotencyKey: key, outcome: "applied" }
          : { idempotencyKey: key, outcome: "refused", code: "UNKNOWN_KIND" };
      }
      if (!this.omit.has(key)) results.push(result);
    }
    return { results, deviceHighWater: device.highWater };
  }

  async deviceStatus(request: MiSuenoDeviceStatusRequest): Promise<MiSuenoDeviceStatusResponse> {
    this.statusCalls += 1;
    if (this.statusAnswer instanceof Error) throw this.statusAnswer;
    if (this.statusAnswer !== undefined) return this.statusAnswer;
    const device = this.devices.get(request.deviceId);
    return { status: device?.secret === request.deviceSecret ? "known" : "unknown" };
  }
}

/** An in-memory Web Locks manager (jsdom has none), shared by "tabs" in one test. */
export class FakeLockManager implements LockManagerLike {
  readonly #held = new Set<string>();

  async request<T>(
    name: string,
    _options: { ifAvailable: true },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T> {
    if (this.#held.has(name)) return callback(null);
    this.#held.add(name);
    try {
      return await callback({ name });
    } finally {
      this.#held.delete(name);
    }
  }
}
