import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkMiSuenoOwner, MI_SUENO_WIPE_WAIT_MS, wipeMiSuenoDevice } from "./entry.js";
import { openVault } from "./runtime/vault.js";
import { MI_SUENO_DB_NAME, ownerHashOf } from "./shared.js";
import { databaseNames, freshIndexedDB } from "./testing/fakes.js";

const KINDS = new Set(["diary.entry"]);

async function vaultFor(userId: string, items = 1): Promise<void> {
  const vault = await openVault({ ownerHash: await ownerHashOf(userId), writeKinds: KINDS });
  for (let n = 0; n < items; n += 1) await vault.enqueue("diary.entry", { n });
  vault.close();
}

/** A connection that, like a stuck tab, never lets go of the database. */
function holdOpen(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(MI_SUENO_DB_NAME);
    request.onsuccess = () => {
      request.result.onversionchange = () => undefined;
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

function withoutIndexedDB(how: "missing" | "throws"): void {
  if (how === "missing") {
    vi.stubGlobal("indexedDB", undefined);
    return;
  }
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    get() {
      throw new DOMException("denied", "SecurityError");
    },
  });
}

let original: PropertyDescriptor | undefined;

beforeEach(() => {
  original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  freshIndexedDB();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (original !== undefined) Object.defineProperty(globalThis, "indexedDB", original);
});

describe("wipeMiSuenoDevice", () => {
  it("waits at most 2 s by default", () => {
    expect(MI_SUENO_WIPE_WAIT_MS).toBe(2_000);
  });

  it("deletes the vault", async () => {
    await vaultFor("user-1");
    expect(await databaseNames()).toContain(MI_SUENO_DB_NAME);
    expect(await wipeMiSuenoDevice()).toBe("deleted");
    expect(await databaseNames()).not.toContain(MI_SUENO_DB_NAME);
  });

  it("creates nothing on a device that never used Mi Sueño", async () => {
    expect(await wipeMiSuenoDevice()).toBe("deleted");
    expect(await databaseNames()).toEqual([]);
  });

  it("returns within its wait when another tab will not let go, and the deletion still completes later", async () => {
    await vaultFor("user-1");
    const stuck = await holdOpen();
    const started = Date.now();
    expect(await wipeMiSuenoDevice({ waitMs: 50 })).toBe("pending");
    expect(Date.now() - started).toBeLessThan(1_000);
    stuck.close();
    await vi.waitFor(async () => {
      expect(await databaseNames()).not.toContain(MI_SUENO_DB_NAME);
    });
  });

  it.each(["missing", "throws"] as const)(
    "resolves at once when IndexedDB is %s (e.g. a private window)",
    async (how) => {
      withoutIndexedDB(how);
      expect(await wipeMiSuenoDevice()).toBe("unavailable");
    },
  );

  it("resolves 'failed', never rejects, when the browser refuses the deletion", async () => {
    const request = {} as IDBOpenDBRequest;
    vi.spyOn(indexedDB, "deleteDatabase").mockReturnValue(request);
    const wiping = wipeMiSuenoDevice({ waitMs: 1_000 });
    const event = new Event("error", { cancelable: true });
    request.onerror?.call(request, event);
    expect(await wiping).toBe("failed");
    expect(event.defaultPrevented).toBe(true);
  });

  it("resolves 'unavailable' when starting the deletion throws", async () => {
    vi.spyOn(indexedDB, "deleteDatabase").mockImplementation(() => {
      throw new DOMException("no", "InvalidStateError");
    });
    expect(await wipeMiSuenoDevice()).toBe("unavailable");
  });
});

describe("checkMiSuenoOwner", () => {
  it("only looks on a device without Mi Sueño data: nothing is created", async () => {
    const open = vi.spyOn(indexedDB, "open");
    expect(await checkMiSuenoOwner("user-1")).toBe("absent");
    expect(open).not.toHaveBeenCalled();
    expect(await databaseNames()).toEqual([]);
  });

  it("creates nothing either where the browser cannot list databases", async () => {
    // Opening starts the creation of an empty database; the check aborts it.
    Object.defineProperty(indexedDB, "databases", { value: undefined, configurable: true });
    const open = vi.spyOn(indexedDB, "open");
    expect(await checkMiSuenoOwner("user-1")).toBe("absent");
    expect(open).toHaveBeenCalledTimes(1);
    Reflect.deleteProperty(indexedDB, "databases");
    expect(await databaseNames()).toEqual([]);
  });

  it("keeps the data of the person who owns it", async () => {
    await vaultFor("user-1", 2);
    expect(await checkMiSuenoOwner("user-1")).toBe("match");
    const vault = await openVault({ ownerHash: await ownerHashOf("user-1") });
    expect(await vault.count()).toBe(2);
    vault.close();
  });

  it("wipes another person's data", async () => {
    await vaultFor("user-1", 2);
    expect(await checkMiSuenoOwner("user-2")).toBe("wiped");
    expect(await databaseNames()).not.toContain(MI_SUENO_DB_NAME);
  });

  it("wipes a database with no owner (or no stores) at all", async () => {
    await new Promise<void>((resolve) => {
      const request = indexedDB.open(MI_SUENO_DB_NAME, 1);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
    });
    expect(await checkMiSuenoOwner("user-1")).toBe("wiped");
    expect(await databaseNames()).not.toContain(MI_SUENO_DB_NAME);
  });

  it.each(["missing", "throws"] as const)("changes nothing when IndexedDB is %s", async (how) => {
    withoutIndexedDB(how);
    expect(await checkMiSuenoOwner("user-1")).toBe("unavailable");
  });

  it("changes nothing when the database cannot be opened", async () => {
    await vaultFor("user-1");
    vi.spyOn(indexedDB, "open").mockImplementation(() => {
      const request = {} as IDBOpenDBRequest;
      queueMicrotask(() => {
        Object.defineProperty(request, "error", { value: new DOMException("x", "UnknownError") });
        request.onerror?.call(request, new Event("error", { cancelable: true }));
      });
      return request;
    });
    expect(await checkMiSuenoOwner("user-2")).toBe("unavailable");
    vi.restoreAllMocks();
    expect(await databaseNames()).toContain(MI_SUENO_DB_NAME);
  });

  it("changes nothing when the owner record cannot be read", async () => {
    await vaultFor("user-1");
    vi.spyOn(IDBObjectStore.prototype, "get").mockImplementation(() => {
      const request = {} as IDBRequest;
      queueMicrotask(() => {
        Object.defineProperty(request, "error", { value: new DOMException("x", "UnknownError") });
        request.onerror?.call(request, new Event("error", { cancelable: true }));
      });
      return request;
    });
    expect(await checkMiSuenoOwner("user-2")).toBe("unavailable");
    vi.restoreAllMocks();
    expect(await databaseNames()).toContain(MI_SUENO_DB_NAME);
  });

  it("never blocks or breaks a wipe started at the same moment", async () => {
    await vaultFor("user-1");
    const [check, wipe] = await Promise.all([
      checkMiSuenoOwner("user-1"),
      wipeMiSuenoDevice({ waitMs: 1_000 }),
    ]);
    // Which one the browser runs first is its choice; both answers are right.
    expect(["match", "absent"]).toContain(check);
    expect(wipe).toBe("deleted");
  });
});

describe("inert while Mi Sueño is off", () => {
  it("does nothing at module load: no request, no database, no log", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const open = vi.spyOn(indexedDB, "open");
    const remove = vi.spyOn(indexedDB, "deleteDatabase");
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level),
    );
    vi.resetModules();
    await import("./entry.js");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
});
