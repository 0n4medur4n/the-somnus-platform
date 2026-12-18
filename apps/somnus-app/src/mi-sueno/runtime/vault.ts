import { type DBSchema, type IDBPDatabase, openDB } from "idb";
import { MI_SUENO_DB_NAME, MI_SUENO_DB_VERSION, OWNER_KEY, STORE } from "../shared.js";
import { createVaultKey, type Sealed, seal, unseal } from "./crypto.js";
import { newDeviceId, newDeviceSecret, newIdempotencyKey } from "./device.js";

/**
 * The device vault: Mi Sueño's IndexedDB database (ADR 0036 §1, §3).
 *
 * Every value that carries data is sealed before it is written. IndexedDB
 * cannot wait for WebCrypto inside a transaction (the transaction commits as
 * soon as it has nothing to do), so sealing always happens first and the
 * transaction only stores bytes.
 *
 * Several tabs may hold the vault open at once. Two things keep them apart:
 * readwrite transactions on the same stores run one at a time across all
 * connections, and every connection closes itself as soon as another one asks
 * to delete or upgrade the database, so a sign-out wipe is never held up by a
 * tab that is still open.
 */

const LAST_SEQ_KEY = "lastSeq";
const REGISTERED_KEY = "registered";
const LEASE_KEY = "syncLease";
const VAULT_KEY_ID = "vault";
const DEVICE_ID = "device";

/**
 * The write kinds this app may queue. EMPTY in B2, exactly like the service's
 * `PRODUCTION_WRITE_KINDS` (owner decision C6): a kind arrives with the phase
 * that needs it, on both sides at once.
 */
export const MI_SUENO_WRITE_KINDS: ReadonlySet<string> = new Set<string>();

type OutboxRecord = Sealed & { rid: string };
type Lease = { holder: string; until: number };

interface VaultSchema extends DBSchema {
  meta: { key: string; value: unknown };
  keys: { key: string; value: CryptoKey };
  secure: { key: string; value: Sealed };
  outbox: { key: number; value: OutboxRecord };
}

/** The device's identity for sync. */
export type DeviceRecord = { deviceId: string; deviceSecret: string };

/** One queued write, opened. `seq` is its device sequence number. */
export type QueuedItem = {
  seq: number;
  idempotencyKey: string;
  kind: string;
  payload: Record<string, unknown>;
  basedOnFlagVersion?: number;
};

/** The vault on this device belongs to someone else (or to no one): it must not be used. */
export class VaultOwnerMismatch extends Error {
  constructor() {
    super("Mi Sueño vault belongs to another owner");
    this.name = "VaultOwnerMismatch";
  }
}

/** The vault was closed, by us or because another tab is deleting it. */
export class VaultClosed extends Error {
  constructor() {
    super("Mi Sueño vault is closed");
    this.name = "VaultClosed";
  }
}

/** A sealed record did not open or did not have its shape. */
export class VaultCorrupt extends Error {
  constructor(what: string) {
    super(`Mi Sueño vault record is unreadable: ${what}`);
    this.name = "VaultCorrupt";
  }
}

/** A write of a kind this app does not register. */
export class UnknownWriteKind extends Error {
  constructor() {
    super("Unknown Mi Sueño write kind");
    this.name = "UnknownWriteKind";
  }
}

function isConstraintError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "ConstraintError";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isLease(value: unknown): value is Lease {
  return (
    isPlainObject(value) &&
    typeof value["holder"] === "string" &&
    typeof value["until"] === "number"
  );
}

export type OpenVaultOptions = {
  /** SHA-256 hex of the signed-in user's id (`ownerHashOf`). */
  ownerHash: string;
  /** Kinds `enqueue` accepts. Defaults to the production list, which is empty. */
  writeKinds?: ReadonlySet<string>;
};

/**
 * Open (or create) the vault for `ownerHash`. A new vault records its owner in
 * the same transaction that creates it, so the database never exists without
 * one. Rejects with `VaultOwnerMismatch` when the vault on this device is not
 * this person's.
 */
export async function openVault(options: OpenVaultOptions): Promise<Vault> {
  const { ownerHash } = options;
  let vault: Vault | undefined;
  const db = await openDB<VaultSchema>(MI_SUENO_DB_NAME, MI_SUENO_DB_VERSION, {
    upgrade(database, oldVersion, _newVersion, tx) {
      if (oldVersion < 1) {
        database.createObjectStore(STORE.meta);
        database.createObjectStore(STORE.keys);
        database.createObjectStore(STORE.secure);
        database.createObjectStore(STORE.outbox);
        void tx.objectStore(STORE.meta).put(ownerHash, OWNER_KEY);
      }
    },
    blocking() {
      // Another connection wants to delete or upgrade the database: step
      // aside at once, so a sign-out wipe in any tab is never blocked by us.
      vault?.close();
    },
    terminated() {
      // The browser closed the connection itself (storage cleared, disk error).
      vault?.close();
    },
  });
  vault = new Vault(db, ownerHash, options.writeKinds ?? MI_SUENO_WRITE_KINDS);
  try {
    const owner = await db.get(STORE.meta, OWNER_KEY);
    if (owner !== ownerHash) throw new VaultOwnerMismatch();
  } catch (error) {
    vault.close();
    throw error;
  }
  return vault;
}

export class Vault {
  #closed = false;

  constructor(
    private readonly db: IDBPDatabase<VaultSchema>,
    private readonly ownerHash: string,
    private readonly writeKinds: ReadonlySet<string>,
  ) {}

  get closed(): boolean {
    return this.#closed;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.db.close();
  }

  #live(): IDBPDatabase<VaultSchema> {
    if (this.#closed) throw new VaultClosed();
    return this.db;
  }

  /** The device key, made on first use. Two tabs making it at once keep the first one stored. */
  async #key(): Promise<CryptoKey> {
    const db = this.#live();
    const stored = await db.get(STORE.keys, VAULT_KEY_ID);
    if (stored !== undefined) return stored;
    const created = await createVaultKey();
    try {
      await db.add(STORE.keys, created, VAULT_KEY_ID);
      return created;
    } catch (error) {
      if (!isConstraintError(error)) throw error;
      const winner = await this.#live().get(STORE.keys, VAULT_KEY_ID);
      if (winner === undefined) throw new VaultCorrupt("key");
      return winner;
    }
  }

  async #openDevice(key: CryptoKey, sealed: Sealed): Promise<DeviceRecord> {
    let value: unknown;
    try {
      value = await unseal(
        key,
        { store: STORE.secure, id: DEVICE_ID, owner: this.ownerHash },
        sealed,
      );
    } catch {
      throw new VaultCorrupt("device");
    }
    if (
      !isPlainObject(value) ||
      typeof value["deviceId"] !== "string" ||
      typeof value["deviceSecret"] !== "string"
    ) {
      throw new VaultCorrupt("device");
    }
    return { deviceId: value["deviceId"], deviceSecret: value["deviceSecret"] };
  }

  /** The device id and secret, made on first use. Every tab gets the same pair. */
  async device(): Promise<DeviceRecord> {
    const key = await this.#key();
    const stored = await this.#live().get(STORE.secure, DEVICE_ID);
    if (stored !== undefined) return this.#openDevice(key, stored);
    const created: DeviceRecord = { deviceId: newDeviceId(), deviceSecret: newDeviceSecret() };
    const sealed = await seal(
      key,
      { store: STORE.secure, id: DEVICE_ID, owner: this.ownerHash },
      created,
    );
    try {
      await this.#live().add(STORE.secure, sealed, DEVICE_ID);
      return created;
    } catch (error) {
      if (!isConstraintError(error)) throw error;
      const winner = await this.#live().get(STORE.secure, DEVICE_ID);
      if (winner === undefined) throw new VaultCorrupt("device");
      return this.#openDevice(key, winner);
    }
  }

  /** True once a sync call has answered successfully for this device: the service knows it. */
  async isRegistered(): Promise<boolean> {
    return (await this.#live().get(STORE.meta, REGISTERED_KEY)) === true;
  }

  async markRegistered(): Promise<void> {
    await this.#live().put(STORE.meta, true, REGISTERED_KEY);
  }

  /**
   * Queue one write. The item is sealed first; then ONE readwrite transaction
   * takes the next sequence number and stores the item under it, so two tabs
   * writing at once can neither share nor skip a number.
   */
  async enqueue(
    kind: string,
    payload: Record<string, unknown>,
    basedOnFlagVersion?: number,
  ): Promise<{ seq: number; idempotencyKey: string }> {
    if (!this.writeKinds.has(kind)) throw new UnknownWriteKind();
    if (!isPlainObject(payload)) throw new TypeError("payload must be an object");
    const key = await this.#key();
    const idempotencyKey = newIdempotencyKey();
    const body: Omit<QueuedItem, "seq"> = { idempotencyKey, kind, payload };
    if (basedOnFlagVersion !== undefined) body.basedOnFlagVersion = basedOnFlagVersion;
    const sealed = await seal(
      key,
      { store: STORE.outbox, id: idempotencyKey, owner: this.ownerHash },
      body,
    );

    const tx = this.#live().transaction([STORE.meta, STORE.outbox], "readwrite");
    const meta = tx.objectStore(STORE.meta);
    const last = await meta.get(LAST_SEQ_KEY);
    const seq = (typeof last === "number" ? last : 0) + 1;
    await Promise.all([
      meta.put(seq, LAST_SEQ_KEY),
      tx.objectStore(STORE.outbox).add({ rid: idempotencyKey, ...sealed }, seq),
      tx.done,
    ]);
    return { seq, idempotencyKey };
  }

  /** The oldest `limit` queued items, opened, in sequence order. */
  async peek(limit: number): Promise<QueuedItem[]> {
    const key = await this.#key();
    const tx = this.#live().transaction(STORE.outbox, "readonly");
    const [seqs, records] = await Promise.all([
      tx.store.getAllKeys(undefined, limit),
      tx.store.getAll(undefined, limit),
      tx.done,
    ]);
    const items: QueuedItem[] = [];
    for (const [index, record] of records.entries()) {
      const seq = seqs[index];
      if (seq === undefined) throw new VaultCorrupt("outbox");
      items.push(await this.#openItem(key, seq, record));
    }
    return items;
  }

  async #openItem(key: CryptoKey, seq: number, record: OutboxRecord): Promise<QueuedItem> {
    let value: unknown;
    try {
      value = await unseal(
        key,
        { store: STORE.outbox, id: record.rid, owner: this.ownerHash },
        record,
      );
    } catch {
      throw new VaultCorrupt("outbox");
    }
    if (
      !isPlainObject(value) ||
      value["idempotencyKey"] !== record.rid ||
      typeof value["kind"] !== "string" ||
      !isPlainObject(value["payload"])
    ) {
      throw new VaultCorrupt("outbox");
    }
    const item: QueuedItem = {
      seq,
      idempotencyKey: record.rid,
      kind: value["kind"],
      payload: value["payload"],
    };
    const flag = value["basedOnFlagVersion"];
    if (typeof flag === "number") item.basedOnFlagVersion = flag;
    return item;
  }

  /** Drop items that have their final answer from the service. */
  async remove(seqs: readonly number[]): Promise<void> {
    if (seqs.length === 0) return;
    const tx = this.#live().transaction(STORE.outbox, "readwrite");
    await Promise.all([...seqs.map((seq) => tx.store.delete(seq)), tx.done]);
  }

  /** How many writes are still waiting to reach the service (the "unsaved changes"). */
  async count(): Promise<number> {
    return this.#live().count(STORE.outbox);
  }

  /**
   * The cross-tab fallback lock, for browsers without `navigator.locks`: take
   * the lease if it is free, expired or already ours. Atomic across tabs.
   */
  async tryLease(holder: string, now: number, ttlMs: number): Promise<boolean> {
    const tx = this.#live().transaction(STORE.meta, "readwrite");
    const current = await tx.store.get(LEASE_KEY);
    if (isLease(current) && current.holder !== holder && current.until > now) {
      await tx.done;
      return false;
    }
    const lease: Lease = { holder, until: now + ttlMs };
    await Promise.all([tx.store.put(lease, LEASE_KEY), tx.done]);
    return true;
  }

  /** Give the lease back, if it is still ours. */
  async releaseLease(holder: string): Promise<void> {
    const tx = this.#live().transaction(STORE.meta, "readwrite");
    const current = await tx.store.get(LEASE_KEY);
    if (isLease(current) && current.holder === holder) {
      await Promise.all([tx.store.delete(LEASE_KEY), tx.done]);
      return;
    }
    await tx.done;
  }
}
