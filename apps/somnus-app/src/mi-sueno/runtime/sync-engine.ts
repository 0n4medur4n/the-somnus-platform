import { MI_SUENO_SYNC_MAX_ITEMS, MiSuenoSyncRequestSchema } from "@somnus/api-contracts";
import { classifyFailure, type FailureKind, type MiSuenoTransport } from "./client.js";
import { LOCK_BUSY, type SyncLock } from "./lock.js";
import {
  type DeviceRecord,
  type QueuedItem,
  type Vault,
  VaultClosed,
  VaultCorrupt,
} from "./vault.js";

/**
 * The outbox sender (ADR 0036 §2).
 *
 * One run at a time in this tab (single flight) and one runner per device
 * across tabs (the sync lock). A run sends the outbox oldest first, at most 50
 * items a call, and drops an item only when the service has given it a final
 * answer: applied, replayed, or refused for a reason that cannot change. Any
 * other outcome keeps the item, and the next call sends it again with the same
 * idempotency key and sequence number, which the service replays.
 *
 * Failures that may pass (no network, 429, 5xx, our own 30 s timeout) wait
 * with capped exponential backoff: never less than 1 s, never more than 5 min,
 * and never more than one timer. Failures that will not pass by themselves
 * (Mi Sueño off, no session, no consent, a request the service rejects) stop
 * the engine and keep the outbox.
 */

/** Our own deadline for one call. An abort is never an answer: the item stays. */
export const REQUEST_TIMEOUT_MS = 30_000;
/** The backoff: first wait about 2 s, doubling, capped at 5 min, never below 1 s. */
export const BACKOFF_BASE_MS = 2_000;
export const BACKOFF_MAX_MS = 300_000;
export const BACKOFF_MIN_MS = 1_000;
/** When another tab holds the sync lock: look again after this long. */
export const LOCK_RETRY_MS = 15_000;

/**
 * The wait before retry number `attempt` (0-based), with jitter from
 * `random` in [0, 1): between half and all of the capped exponential.
 */
export function backoffDelay(attempt: number, random: number): number {
  const exponential = BACKOFF_BASE_MS * 2 ** Math.min(attempt, 30);
  const capped = Math.min(BACKOFF_MAX_MS, exponential);
  return Math.max(BACKOFF_MIN_MS, Math.round(capped * (0.5 + 0.5 * random)));
}

/** Our own timeout fired. Transient by `classifyFailure`: the item is kept. */
export class RequestTimedOut extends Error {
  constructor() {
    super("Mi Sueño request timed out");
    this.name = "RequestTimedOut";
  }
}

export type SyncStopReason =
  | Exclude<FailureKind, "transient">
  | "wiped"
  | "closed"
  | "corrupt"
  | "disposed";

export type SyncEngineState =
  | { phase: "idle" }
  | { phase: "running" }
  | { phase: "waiting"; delayMs: number }
  | { phase: "stopped"; reason: SyncStopReason };

export type Scheduler = {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

const realScheduler: Scheduler = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type SyncEngineOptions = {
  vault: Vault;
  transport: MiSuenoTransport;
  lock: SyncLock;
  /** Deletes the whole vault; `wipeMiSuenoDevice` in the app. */
  wipe: () => Promise<unknown>;
  scheduler?: Scheduler;
  random?: () => number;
  /** Where the `online` event comes from; `window` in the app. */
  events?: Pick<EventTarget, "addEventListener" | "removeEventListener"> | undefined;
};

type RunOutcome =
  | { kind: "done" }
  | { kind: "retry" }
  | { kind: "busy" }
  | { kind: "stop"; reason: SyncStopReason }
  | { kind: "wipe" };

export class SyncEngine {
  readonly #vault: Vault;
  readonly #transport: MiSuenoTransport;
  readonly #lock: SyncLock;
  readonly #wipe: () => Promise<unknown>;
  readonly #scheduler: Scheduler;
  readonly #random: () => number;
  readonly #events: SyncEngineOptions["events"];

  #state: SyncEngineState = { phase: "idle" };
  #current: Promise<void> | undefined;
  #again = false;
  #timer: unknown;
  #attempt = 0;
  #listening = false;

  constructor(options: SyncEngineOptions) {
    this.#vault = options.vault;
    this.#transport = options.transport;
    this.#lock = options.lock;
    this.#wipe = options.wipe;
    this.#scheduler = options.scheduler ?? realScheduler;
    this.#random = options.random ?? Math.random;
    this.#events = options.events;
  }

  get state(): SyncEngineState {
    return this.#state;
  }

  /** Listen for `online` and send what is waiting. Nothing happens before this is called. */
  start(): Promise<void> {
    if (this.#state.phase === "stopped") return Promise.resolve();
    if (!this.#listening && this.#events !== undefined) {
      this.#events.addEventListener("online", this.#onOnline);
      this.#listening = true;
    }
    return this.kick();
  }

  /** Stop for good: no more calls, no timer, no listener. The outbox stays. */
  dispose(): void {
    this.#halt("disposed");
  }

  /**
   * Send now, unless a run is going (it will look again when it ends) or a
   * backoff is waiting (it is not cut short: a burst of writes must not turn a
   * failing service into a busy loop). Resolves when the run it joined ends.
   */
  kick(): Promise<void> {
    if (this.#state.phase === "stopped" || this.#state.phase === "waiting") {
      return this.#current ?? Promise.resolve();
    }
    if (this.#current !== undefined) {
      this.#again = true;
      return this.#current;
    }
    this.#current = this.#runLoop().finally(() => {
      this.#current = undefined;
    });
    return this.#current;
  }

  /** Resolves when no run is in progress. */
  settled(): Promise<void> {
    return this.#current ?? Promise.resolve();
  }

  /** Queue a write and send it as soon as the engine can. */
  async write(
    kind: string,
    payload: Record<string, unknown>,
    basedOnFlagVersion?: number,
  ): Promise<{ seq: number; idempotencyKey: string }> {
    const queued = await this.#vault.enqueue(kind, payload, basedOnFlagVersion);
    void this.kick();
    return queued;
  }

  /**
   * How many writes have not reached the service yet. The sign-out
   * confirmation (PR 10) warns with this number before the wipe.
   */
  unsavedCount(): Promise<number> {
    return this.#vault.count();
  }

  readonly #onOnline = (): void => {
    if (this.#state.phase !== "waiting") return;
    this.#clearTimer();
    this.#attempt = 0;
    this.#state = { phase: "idle" };
    void this.kick();
  };

  /** A method, not an inline check: the state changes while a run awaits. */
  #isStopped(): boolean {
    return this.#state.phase === "stopped";
  }

  #clearTimer(): void {
    if (this.#timer === undefined) return;
    this.#scheduler.clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #halt(reason: SyncStopReason): void {
    this.#clearTimer();
    if (this.#listening) {
      this.#events?.removeEventListener("online", this.#onOnline);
      this.#listening = false;
    }
    this.#state = { phase: "stopped", reason };
  }

  #wait(delayMs: number): void {
    this.#clearTimer();
    this.#state = { phase: "waiting", delayMs };
    this.#timer = this.#scheduler.setTimeout(() => {
      this.#timer = undefined;
      if (this.#state.phase !== "waiting") return;
      this.#state = { phase: "idle" };
      void this.kick();
    }, delayMs);
  }

  async #runLoop(): Promise<void> {
    do {
      this.#again = false;
      this.#state = { phase: "running" };
      const outcome = await this.#runOnce();
      if (this.#isStopped()) return;
      switch (outcome.kind) {
        case "done":
          this.#state = { phase: "idle" };
          break;
        case "retry":
          this.#wait(backoffDelay(this.#attempt, this.#random()));
          this.#attempt += 1;
          return;
        case "busy":
          this.#wait(LOCK_RETRY_MS);
          return;
        case "stop":
          this.#halt(outcome.reason);
          return;
        case "wipe":
          this.#halt("wiped");
          this.#vault.close();
          try {
            await this.#wipe();
          } catch {
            // The wipe never throws; if it ever did, the vault stays closed.
          }
          return;
      }
    } while (this.#again);
  }

  async #runOnce(): Promise<RunOutcome> {
    try {
      const outcome = await this.#lock.run((renew) => this.#drain(renew));
      return outcome === LOCK_BUSY ? { kind: "busy" } : outcome;
    } catch (error) {
      if (error instanceof VaultClosed) return { kind: "stop", reason: "closed" };
      if (error instanceof VaultCorrupt) return { kind: "stop", reason: "corrupt" };
      return { kind: "retry" };
    }
  }

  async #drain(renew: () => Promise<void>): Promise<RunOutcome> {
    const device = await this.#vault.device();
    let registered = await this.#vault.isRegistered();
    for (;;) {
      if (this.#isStopped()) return { kind: "done" };
      await renew();
      const items = await this.#vault.peek(MI_SUENO_SYNC_MAX_ITEMS);
      if (items.length === 0) return { kind: "done" };

      const request = MiSuenoSyncRequestSchema.safeParse(syncRequest(device, items));
      if (!request.success) return { kind: "stop", reason: "defect" };

      let response: Awaited<ReturnType<MiSuenoTransport["sync"]>>;
      try {
        response = await this.#withTimeout((signal) => this.#transport.sync(request.data, signal));
      } catch (error) {
        const failure = classifyFailure(error);
        if (failure === "transient") return { kind: "retry" };
        if (failure === "unauthenticated") return this.#onUnauthenticated(device, registered);
        return { kind: "stop", reason: failure };
      }

      // A successful answer: from now on the service knows this device.
      if (!registered) {
        await this.#vault.markRegistered();
        registered = true;
      }

      const answers = new Map(response.results.map((result) => [result.idempotencyKey, result]));
      const final: number[] = [];
      let waiting = false;
      for (const item of items) {
        const answer = answers.get(item.idempotencyKey);
        // No answer, or "an earlier item has not arrived" (P3): keep it.
        if (
          answer === undefined ||
          (answer.outcome === "refused" && answer.code === "SEQUENCE_GAP")
        ) {
          waiting = true;
          continue;
        }
        final.push(item.seq);
      }
      await this.#vault.remove(final);
      if (waiting) return { kind: "retry" };
      this.#attempt = 0;
    }
  }

  /**
   * No session. A device that never had a successful sync keeps everything:
   * the service has nothing of it to lose. A registered device asks once
   * whether the service still knows it; `unknown` means the account (and the
   * device with it) was erased elsewhere, so this copy is wiped too. Any other
   * answer, or no answer, keeps the data.
   */
  async #onUnauthenticated(device: DeviceRecord, registered: boolean): Promise<RunOutcome> {
    if (!registered) return { kind: "stop", reason: "unauthenticated" };
    try {
      const { status } = await this.#withTimeout((signal) =>
        this.#transport.deviceStatus(
          { deviceId: device.deviceId, deviceSecret: device.deviceSecret },
          signal,
        ),
      );
      if (status === "unknown") return { kind: "wipe" };
    } catch {
      // No answer is not "unknown".
    }
    return { kind: "stop", reason: "unauthenticated" };
  }

  /**
   * Run a call with our deadline. The call gets the signal; and if it ignores
   * it, the deadline still rejects, so a run can never hang.
   */
  #withTimeout<T>(call: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    return new Promise<T>((resolve, reject) => {
      const timer = this.#scheduler.setTimeout(() => {
        controller.abort();
        reject(new RequestTimedOut());
      }, REQUEST_TIMEOUT_MS);
      call(controller.signal).then(
        (value) => {
          this.#scheduler.clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          this.#scheduler.clearTimeout(timer);
          reject(error);
        },
      );
    });
  }
}

function syncRequest(device: DeviceRecord, items: readonly QueuedItem[]) {
  return {
    deviceId: device.deviceId,
    deviceSecret: device.deviceSecret,
    items: items.map((item) => ({
      idempotencyKey: item.idempotencyKey,
      deviceId: device.deviceId,
      deviceSeq: item.seq,
      kind: item.kind,
      payload: item.payload,
      ...(item.basedOnFlagVersion === undefined
        ? {}
        : { basedOnFlagVersion: item.basedOnFlagVersion }),
    })),
  };
}
