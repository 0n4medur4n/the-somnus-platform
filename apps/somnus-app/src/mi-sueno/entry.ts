import { MI_SUENO_DB_NAME, OWNER_KEY, ownerHashOf, STORE } from "./shared.js";

/**
 * The only part of Mi Sueño the rest of the app may import (B2, PR 9).
 *
 * Both functions work on a device that has never used Mi Sueño -- every
 * device today -- without creating anything, sending anything or logging
 * anything, and neither ever throws: they sit on the sign-in and sign-out
 * paths of every user. Nothing here runs at module load.
 *
 * The runtime (`runtime/`: vault, sync engine) is NOT imported from here or
 * from anywhere outside this folder in B2, so it is not in the production
 * bundle at all. It arrives with the Mi Sueño screens.
 */

/** How long a wipe waits for other tabs to let go of the database. */
export const MI_SUENO_WIPE_WAIT_MS = 2_000;

/**
 * - `deleted`: the database is gone (or never existed).
 * - `pending`: another connection held it past the wait; the deletion stays
 *   queued in the browser and completes as soon as that connection closes.
 * - `unavailable`: no IndexedDB here (some private modes), so nothing to wipe.
 * - `failed`: the browser refused the deletion.
 */
export type WipeOutcome = "deleted" | "pending" | "unavailable" | "failed";

/**
 * Delete everything Mi Sueño keeps on this device: the outbox, the device
 * secret and the key. Resolves within `waitMs` whatever happens and never
 * rejects, so sign-out is never held up or broken by it.
 *
 * Callers:
 * - `AuthProvider.logout`, on every sign-out (ADR 0036 §1).
 * - `checkMiSuenoOwner`, when another person signs in on this device.
 * - The sync engine, when the service no longer knows the device.
 * - FUTURE, not wired in this PR: feat/account-erasure, right after
 *   `DELETE /v1/me` succeeds (ADR 0035 §6). The service deletes the device
 *   with the account; this deletes the device's own copy.
 */
export function wipeMiSuenoDevice(options: { waitMs?: number } = {}): Promise<WipeOutcome> {
  const waitMs = options.waitMs ?? MI_SUENO_WIPE_WAIT_MS;
  return new Promise<WipeOutcome>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (outcome: WipeOutcome): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(outcome);
    };
    try {
      // Reading `indexedDB` itself throws in some contexts (opaque origins).
      const factory: IDBFactory | undefined = globalThis.indexedDB;
      if (factory === undefined || factory === null) {
        finish("unavailable");
        return;
      }
      const request = factory.deleteDatabase(MI_SUENO_DB_NAME);
      request.onsuccess = () => finish("deleted");
      request.onerror = (event) => {
        event.preventDefault();
        finish("failed");
      };
    } catch {
      finish("unavailable");
      return;
    }
    timer = setTimeout(() => finish("pending"), waitMs);
  });
}

/** No Mi Sueño database on this device. */
const ABSENT: unique symbol = Symbol("absent");

/**
 * The stored owner hash, `undefined` when the database has none, or ABSENT
 * when there is no database. Opening without a version would create an empty
 * database; aborting the upgrade that creation starts deletes it again.
 */
function readOwner(factory: IDBFactory): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let creating = false;
    const request = factory.open(MI_SUENO_DB_NAME);
    request.onupgradeneeded = () => {
      creating = true;
      request.transaction?.abort();
    };
    request.onerror = (event) => {
      event.preventDefault();
      if (creating) resolve(ABSENT);
      else reject(request.error);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (!db.objectStoreNames.contains(STORE.meta)) {
        db.close();
        resolve(undefined);
        return;
      }
      const get = db.transaction(STORE.meta, "readonly").objectStore(STORE.meta).get(OWNER_KEY);
      get.onsuccess = () => {
        db.close();
        resolve(get.result);
      };
      get.onerror = (event) => {
        event.preventDefault();
        db.close();
        reject(get.error);
      };
    };
  });
}

/**
 * - `absent`: no Mi Sueño data on this device (every device today).
 * - `match`: the data belongs to this user.
 * - `wiped`: it belonged to someone else, or to no one; it is gone now.
 * - `unavailable`: IndexedDB could not be read; nothing was changed.
 */
export type OwnerCheck = "absent" | "match" | "wiped" | "unavailable";

/**
 * After sign-in: if the Mi Sueño data on this device is not this user's,
 * wipe it, so one person never sees or sends another's (ADR 0036 §1). The
 * device keeps a SHA-256 of the owner's user id, never the id itself.
 * Never rejects.
 */
export async function checkMiSuenoOwner(userId: string): Promise<OwnerCheck> {
  let owner: unknown;
  try {
    const factory: IDBFactory | undefined = globalThis.indexedDB;
    if (factory === undefined || factory === null) return "unavailable";
    // Where the browser can list databases, a device without one is never opened.
    if (typeof factory.databases === "function") {
      const databases = await factory.databases();
      if (!databases.some((database) => database.name === MI_SUENO_DB_NAME)) return "absent";
    }
    owner = await readOwner(factory);
    if (owner === ABSENT) return "absent";
    if (owner === (await ownerHashOf(userId))) return "match";
  } catch {
    return "unavailable";
  }
  await wipeMiSuenoDevice();
  return "wiped";
}
