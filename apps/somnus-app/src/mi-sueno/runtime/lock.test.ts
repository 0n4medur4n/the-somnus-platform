import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ownerHashOf } from "../shared.js";
import { FakeLockManager, freshIndexedDB } from "../testing/fakes.js";
import {
  createSyncLock,
  defaultLockManager,
  LOCK_BUSY,
  MI_SUENO_SYNC_LOCK,
  SYNC_LEASE_TTL_MS,
  SyncLeaseLost,
} from "./lock.js";
import { openVault, type Vault } from "./vault.js";

let vault: Vault;
let now = 0;
const clock = () => now;

beforeEach(async () => {
  freshIndexedDB();
  now = 1_000;
  vault = await openVault({ ownerHash: await ownerHashOf("user-1") });
});

afterEach(() => {
  vault.close();
  vi.unstubAllGlobals();
});

describe("the sync lock with Web Locks", () => {
  it("uses the browser's lock manager when there is one", () => {
    const locks = new FakeLockManager();
    vi.stubGlobal("navigator", { locks });
    expect(defaultLockManager()).toBe(locks);
    vi.stubGlobal("navigator", {});
    expect(defaultLockManager()).toBeUndefined();
    vi.stubGlobal("navigator", undefined);
    expect(defaultLockManager()).toBeUndefined();
  });

  it("runs one task at a time per device and answers BUSY to the other at once", async () => {
    const locks = new FakeLockManager();
    const request = vi.spyOn(locks, "request");
    const a = createSyncLock(vault, { locks, now: clock, holder: "a" });
    const b = createSyncLock(vault, { locks, now: clock, holder: "b" });
    let release: () => void = () => undefined;
    const first = a.run(async (renew) => {
      await renew();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return "a-done";
    });
    expect(await b.run(async () => "b-ran")).toBe(LOCK_BUSY);
    release();
    expect(await first).toBe("a-done");
    expect(await b.run(async () => "b-ran")).toBe("b-ran");
    expect(request.mock.calls[0]?.[0]).toBe(MI_SUENO_SYNC_LOCK);
    expect(request.mock.calls[0]?.[1]).toEqual({ ifAvailable: true });
  });
});

describe("the sync lock without Web Locks (fallback lease)", () => {
  it("runs one task at a time and gives the lease back afterwards", async () => {
    const a = createSyncLock(vault, { locks: undefined, now: clock, holder: "a" });
    const b = createSyncLock(vault, { locks: undefined, now: clock, holder: "b" });
    let release: () => void = () => undefined;
    const first = a.run(
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve("a-done");
        }),
    );
    await vi.waitFor(async () => expect(await vault.tryLease("probe", now, 1)).toBe(false));
    expect(await b.run(async () => "b-ran")).toBe(LOCK_BUSY);
    release();
    expect(await first).toBe("a-done");
    expect(await b.run(async () => "b-ran")).toBe("b-ran");
  });

  it("gives the lease back when the task fails", async () => {
    const a = createSyncLock(vault, { locks: undefined, now: clock, holder: "a" });
    const b = createSyncLock(vault, { locks: undefined, now: clock, holder: "b" });
    await expect(a.run(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(await b.run(async () => "b-ran")).toBe("b-ran");
  });

  it("is taken over when its holder vanished, and the old holder stops at its next renewal", async () => {
    const a = createSyncLock(vault, { locks: undefined, now: clock, holder: "a" });
    const b = createSyncLock(vault, { locks: undefined, now: clock, holder: "b" });
    const result = a.run(async (renew) => {
      await renew();
      now += SYNC_LEASE_TTL_MS + 1;
      expect(await b.run(async () => "b-took-over")).toBe("b-took-over");
      await vault.tryLease("b", now, SYNC_LEASE_TTL_MS);
      await renew();
      return "a-kept-going";
    });
    await expect(result).rejects.toBeInstanceOf(SyncLeaseLost);
  });

  it("does not fail when the vault was closed under it (a wipe)", async () => {
    const a = createSyncLock(vault, { locks: undefined, now: clock, holder: "a" });
    expect(
      await a.run(async () => {
        vault.close();
        return "done";
      }),
    ).toBe("done");
  });
});
