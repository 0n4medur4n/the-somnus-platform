import "fake-indexeddb/auto";
import { openDB } from "idb";
import { beforeEach, describe, expect, it } from "vitest";
import { wipeMiSuenoDevice } from "../entry.js";
import { MI_SUENO_DB_NAME, OWNER_KEY, ownerHashOf, STORE } from "../shared.js";
import { databaseNames, freshIndexedDB, latin1 } from "../testing/fakes.js";
import { seal } from "./crypto.js";
import {
  MI_SUENO_WRITE_KINDS,
  openVault,
  UnknownWriteKind,
  type Vault,
  VaultClosed,
  VaultCorrupt,
  VaultOwnerMismatch,
} from "./vault.js";

const KINDS = new Set(["diary.entry"]);
let owner: string;

/** A raw look at the stores, as an attacker with the disk would see them. */
async function raw() {
  return openDB(MI_SUENO_DB_NAME);
}

function open(ownerHash = owner): Promise<Vault> {
  return openVault({ ownerHash, writeKinds: KINDS });
}

beforeEach(async () => {
  freshIndexedDB();
  owner = await ownerHashOf("user-1");
});

describe("opening the vault", () => {
  it("records the owner hash in the transaction that creates the database", async () => {
    const vault = await open();
    vault.close();
    const db = await raw();
    expect(await db.get(STORE.meta, OWNER_KEY)).toBe(owner);
    expect([...db.objectStoreNames].sort()).toEqual(["keys", "meta", "outbox", "secure"]);
    db.close();
  });

  it("opens again for the same person", async () => {
    (await open()).close();
    const again = await open();
    expect(await again.count()).toBe(0);
    again.close();
  });

  it("refuses another person's vault, and leaves it closed and intact", async () => {
    const first = await open();
    await first.enqueue("diary.entry", { a: 1 });
    first.close();
    await expect(open(await ownerHashOf("user-2"))).rejects.toBeInstanceOf(VaultOwnerMismatch);
    const back = await open();
    expect(await back.count()).toBe(1);
    back.close();
  });

  it("refuses a database that has no owner record", async () => {
    (await open()).close();
    const db = await raw();
    await db.delete(STORE.meta, OWNER_KEY);
    db.close();
    await expect(open()).rejects.toBeInstanceOf(VaultOwnerMismatch);
  });

  it("defaults to the production kinds, which are none in B2", async () => {
    expect(MI_SUENO_WRITE_KINDS.size).toBe(0);
    const vault = await openVault({ ownerHash: owner });
    await expect(vault.enqueue("diary.entry", { a: 1 })).rejects.toBeInstanceOf(UnknownWriteKind);
    expect(await vault.count()).toBe(0);
    vault.close();
  });
});

describe("the outbox", () => {
  it("numbers writes 1, 2, 3 and returns them oldest first, opened", async () => {
    const vault = await open();
    const a = await vault.enqueue("diary.entry", { n: 1 });
    const b = await vault.enqueue("diary.entry", { n: 2 }, 7);
    const c = await vault.enqueue("diary.entry", { n: 3 });
    expect([a.seq, b.seq, c.seq]).toEqual([1, 2, 3]);
    const items = await vault.peek(50);
    expect(items).toEqual([
      { seq: 1, idempotencyKey: a.idempotencyKey, kind: "diary.entry", payload: { n: 1 } },
      {
        seq: 2,
        idempotencyKey: b.idempotencyKey,
        kind: "diary.entry",
        payload: { n: 2 },
        basedOnFlagVersion: 7,
      },
      { seq: 3, idempotencyKey: c.idempotencyKey, kind: "diary.entry", payload: { n: 3 } },
    ]);
    expect(await vault.peek(2)).toHaveLength(2);
    expect(await vault.count()).toBe(3);
    vault.close();
  });

  it("refuses an unknown kind and a payload that is not an object, storing nothing", async () => {
    const vault = await open();
    await expect(vault.enqueue("other.kind", {})).rejects.toBeInstanceOf(UnknownWriteKind);
    await expect(
      vault.enqueue("diary.entry", [] as unknown as Record<string, unknown>),
    ).rejects.toBeInstanceOf(TypeError);
    expect(await vault.count()).toBe(0);
    vault.close();
  });

  it("never reuses a number, even after items are removed", async () => {
    const vault = await open();
    await vault.enqueue("diary.entry", { n: 1 });
    await vault.enqueue("diary.entry", { n: 2 });
    await vault.remove([1, 2]);
    await vault.remove([]);
    expect(await vault.count()).toBe(0);
    expect((await vault.enqueue("diary.entry", { n: 3 })).seq).toBe(3);
    vault.close();
  });

  it("keeps items and the device sealed at rest: no payload, secret or user id in the clear", async () => {
    const vault = await open();
    await vault.enqueue("diary.entry", { note: "SENTINEL-NOTE" });
    const device = await vault.device();
    vault.close();
    const db = await raw();
    const dump = JSON.stringify(
      await Promise.all(
        [STORE.meta, STORE.secure, STORE.outbox].map(async (store) => ({
          keys: await db.getAllKeys(store),
          values: (await db.getAll(store)).map((value: unknown) =>
            value !== null && typeof value === "object" && "ct" in value
              ? latin1((value as { ct: ArrayBuffer }).ct)
              : value,
          ),
        })),
      ),
    );
    db.close();
    expect(dump).not.toContain("SENTINEL-NOTE");
    expect(dump).not.toContain("diary.entry");
    expect(dump).not.toContain(device.deviceSecret);
    expect(dump).not.toContain("user-1");
  });

  it("treats a record whose bytes or id were altered as unreadable", async () => {
    const vault = await open();
    await vault.enqueue("diary.entry", { n: 1 });
    const db = await raw();
    const record = await db.get(STORE.outbox, 1);
    await db.put(STORE.outbox, { ...record, rid: "00000000-0000-4000-8000-000000000000" }, 1);
    await expect(vault.peek(50)).rejects.toBeInstanceOf(VaultCorrupt);
    db.close();
    vault.close();
  });

  it.each([
    ["a kind that is not text", (rid: string) => ({ idempotencyKey: rid, kind: 5, payload: {} })],
    [
      "a payload that is not an object",
      (rid: string) => ({ idempotencyKey: rid, kind: "a.b", payload: 1 }),
    ],
    ["another idempotency key inside", () => ({ idempotencyKey: "x", kind: "a.b", payload: {} })],
    ["no object at all", () => "text"],
  ])("treats a well-sealed record with %s as unreadable", async (_label, body) => {
    const vault = await open();
    const { idempotencyKey } = await vault.enqueue("diary.entry", { n: 1 });
    const db = await raw();
    const key = (await db.get(STORE.keys, "vault")) as CryptoKey;
    const sealed = await seal(
      key,
      { store: STORE.outbox, id: idempotencyKey, owner },
      body(idempotencyKey),
    );
    await db.put(STORE.outbox, { rid: idempotencyKey, ...sealed }, 1);
    db.close();
    await expect(vault.peek(50)).rejects.toBeInstanceOf(VaultCorrupt);
    vault.close();
  });

  it("treats a well-sealed device record of the wrong shape as unreadable", async () => {
    const vault = await open();
    await vault.device();
    const db = await raw();
    const key = (await db.get(STORE.keys, "vault")) as CryptoKey;
    const sealed = await seal(key, { store: STORE.secure, id: "device", owner }, { deviceId: 1 });
    await db.put(STORE.secure, sealed, "device");
    db.close();
    await expect(vault.device()).rejects.toBeInstanceOf(VaultCorrupt);
    vault.close();
  });
});

describe("the device record", () => {
  it("is made once and is the same for every connection", async () => {
    const vault = await open();
    const first = await vault.device();
    expect(await vault.device()).toEqual(first);
    const other = await open();
    expect(await other.device()).toEqual(first);
    vault.close();
    other.close();
  });

  it("comes out the same when two tabs make it at the same moment", async () => {
    const a = await open();
    const b = await open();
    const [fromA, fromB] = await Promise.all([a.device(), b.device()]);
    expect(fromA).toEqual(fromB);
    expect(await a.device()).toEqual(fromA);
    // Both tabs ended up with one key: each opens what the other sealed.
    await a.enqueue("diary.entry", { from: "a" });
    await b.enqueue("diary.entry", { from: "b" });
    expect((await a.peek(50)).map((item) => item.payload)).toEqual([{ from: "a" }, { from: "b" }]);
    a.close();
    b.close();
  });

  it("is unreadable once altered", async () => {
    const vault = await open();
    await vault.device();
    const db = await raw();
    const record = await db.get(STORE.secure, "device");
    const altered = new Uint8Array(record.ct.slice(0));
    altered[3] = (altered[3] ?? 0) ^ 1;
    await db.put(STORE.secure, { iv: record.iv, ct: altered.buffer }, "device");
    db.close();
    await expect(vault.device()).rejects.toBeInstanceOf(VaultCorrupt);
    vault.close();
  });

  it("starts unregistered and remembers a registration", async () => {
    const vault = await open();
    expect(await vault.isRegistered()).toBe(false);
    await vault.markRegistered();
    expect(await vault.isRegistered()).toBe(true);
    vault.close();
  });
});

describe("two tabs writing at once (addition A)", () => {
  it("never gives two items the same number and never skips one", async () => {
    const tabA = await open();
    const tabB = await open();
    const writes = Array.from({ length: 60 }, (_, n) =>
      (n % 2 === 0 ? tabA : tabB).enqueue("diary.entry", { n }),
    );
    const results = await Promise.all(writes);
    const seqs = results.map((result) => result.seq).sort((x, y) => x - y);
    expect(seqs).toEqual(Array.from({ length: 60 }, (_, n) => n + 1));
    const items = await tabA.peek(100);
    expect(items.map((item) => item.seq)).toEqual(seqs);
    expect(new Set(items.map((item) => item.idempotencyKey)).size).toBe(60);
    tabA.close();
    tabB.close();
  });
});

describe("the fallback lease", () => {
  it("goes to one holder at a time, expires, and is given back only by its holder", async () => {
    const vault = await open();
    expect(await vault.tryLease("a", 1_000, 100)).toBe(true);
    expect(await vault.tryLease("b", 1_050, 100)).toBe(false);
    expect(await vault.tryLease("a", 1_050, 100)).toBe(true);
    await vault.releaseLease("b");
    expect(await vault.tryLease("b", 1_100, 100)).toBe(false);
    expect(await vault.tryLease("b", 1_151, 100)).toBe(true);
    await vault.releaseLease("b");
    expect(await vault.tryLease("a", 1_152, 100)).toBe(true);
    vault.close();
  });
});

describe("closing for a wipe (addition B)", () => {
  it("closes itself when another connection deletes the database, so the wipe is not blocked", async () => {
    const vault = await open();
    await vault.enqueue("diary.entry", { n: 1 });
    expect(await wipeMiSuenoDevice({ waitMs: 1_000 })).toBe("deleted");
    expect(vault.closed).toBe(true);
    expect(await databaseNames()).not.toContain(MI_SUENO_DB_NAME);
    await expect(vault.count()).rejects.toBeInstanceOf(VaultClosed);
    vault.close();
  });
});
