import type { Vault } from "./vault.js";

/**
 * One sync runner per device, across every tab (ADR 0036 §2): two tabs
 * sending the same outbox at once would send each item twice.
 *
 * Where the browser has the Web Locks API, its lock does this exactly and is
 * released by the browser if the tab dies. Where it does not, a lease in the
 * vault stands in: taken in one readwrite transaction (atomic across tabs),
 * renewed before every batch, released at the end, and simply expiring if the
 * tab that held it is gone.
 */

export const MI_SUENO_SYNC_LOCK = "somnus-mi-sueno-sync";

/** How long a fallback lease lasts without renewal: three request timeouts. */
export const SYNC_LEASE_TTL_MS = 90_000;

/** Returned at once, without running anything, when another runner holds the lock. */
export const LOCK_BUSY: unique symbol = Symbol("mi-sueno-sync-lock-busy");

/** The fallback lease went to another runner while this one was paused. */
export class SyncLeaseLost extends Error {
  constructor() {
    super("Mi Sueño sync lease lost");
    this.name = "SyncLeaseLost";
  }
}

/** The part of `navigator.locks` this module uses. */
export type LockManagerLike = {
  request<T>(
    name: string,
    options: { ifAvailable: true },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T>;
};

export type SyncLock = {
  /**
   * Run `task` holding the lock, or return `LOCK_BUSY` if another runner has
   * it. `renew` keeps a fallback lease alive; call it before every batch.
   */
  run<T>(task: (renew: () => Promise<void>) => Promise<T>): Promise<T | typeof LOCK_BUSY>;
};

export type SyncLockOptions = {
  /** Defaults to `navigator.locks` when the browser has it. */
  locks?: LockManagerLike | undefined;
  now: () => number;
  /** This runner's id for the fallback lease. */
  holder: string;
};

export function defaultLockManager(): LockManagerLike | undefined {
  const nav = globalThis.navigator as (Navigator & { locks?: LockManagerLike }) | undefined;
  return nav?.locks;
}

export function createSyncLock(vault: Vault, options: SyncLockOptions): SyncLock {
  const { locks, now, holder } = options;
  if (locks !== undefined) {
    return {
      run: (task) =>
        locks.request(MI_SUENO_SYNC_LOCK, { ifAvailable: true }, async (lock) =>
          lock === null ? LOCK_BUSY : task(async () => {}),
        ),
    };
  }
  return {
    async run(task) {
      if (!(await vault.tryLease(holder, now(), SYNC_LEASE_TTL_MS))) return LOCK_BUSY;
      const renew = async (): Promise<void> => {
        // Another tab took over an expired lease: stop before sending anything.
        if (!(await vault.tryLease(holder, now(), SYNC_LEASE_TTL_MS))) throw new SyncLeaseLost();
      };
      try {
        return await task(renew);
      } finally {
        // A closed vault (wiped meanwhile) has no lease left to give back.
        await vault.releaseLease(holder).catch(() => undefined);
      }
    },
  };
}
