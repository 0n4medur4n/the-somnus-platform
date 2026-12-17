import { randomUUID } from "node:crypto";
import type { MiSuenoSyncRequest } from "@somnus/api-contracts";
import type { Pool } from "mysql2/promise";
import { expect } from "vitest";
import type { PersonScope } from "../../src/domain/person-scope.js";
import { WriteKindRegistry } from "../../src/domain/write-kinds.js";
import {
  type MigrateCommandDeps,
  readMigrationTags,
  runWellnessMigrateCommand,
} from "../../src/infrastructure/db/migrate-command.js";
import {
  createWellnessDb,
  createWellnessPool,
  type WellnessDb,
} from "../../src/infrastructure/db/wellness-db.client.js";
import {
  DB_HEALTH,
  type DbHealth,
  WellnessDbModule,
} from "../../src/infrastructure/db/wellness-db.module.js";
import { AccountService } from "../../src/modules/mi-sueno/account.service.js";
import { SyncService } from "../../src/modules/mi-sueno/sync.service.js";
import {
  deviceSecret,
  type ProbeApplied,
  probeKind,
  rowsOfPerson,
  userId,
  uuid4,
} from "../integration/support/harness.js";
import { scrubbed } from "./scratch-guard.js";

/**
 * The checks of the manual TiDB compatibility check, B to F, written once and
 * run twice: on the scratch TiDB cluster by test/tidb-scratch/wellness.scratch.test.ts
 * (behind the guard), and on the loopback MySQL 8.4 by
 * test/integration/tidb-scratch-checks.test.ts, which proves their logic.
 * A (the facts) is read here too, but only means something on TiDB.
 *
 * They use the service's real code: the migrate command, SyncService,
 * AccountService and the readiness probe's own query.
 */

export type Facts = {
  version: string;
  txnMode: string;
  characterSet: string;
  collation: string;
};

/** A. Non-secret facts of a connection to somnus_wellness. @@tidb_txn_mode exists on TiDB only. */
export async function readFacts(pool: Pool): Promise<Facts> {
  const [rows] = await pool.query(
    "SELECT VERSION() AS version, @@tidb_txn_mode AS txnMode, @@character_set_database AS characterSet, @@collation_database AS collation",
  );
  const row = (rows as unknown as Array<Record<string, unknown>>)[0] ?? {};
  return {
    version: String(row["version"] ?? ""),
    txnMode: String(row["txnMode"] ?? ""),
    characterSet: String(row["characterSet"] ?? ""),
    collation: String(row["collation"] ?? ""),
  };
}

export function factLines(facts: Facts): string[] {
  return [
    `[fact] VERSION(): ${facts.version}`,
    `[fact] @@tidb_txn_mode: ${facts.txnMode}`,
    `[fact] @@character_set_database: ${facts.characterSet}`,
    `[fact] @@collation_database: ${facts.collation}`,
  ];
}

/**
 * B. The real `node dist/migrate.js` code on an empty somnus_wellness, with the
 * env the caller gives (on TiDB: NODE_ENV=production, TLS on). Applies every
 * migration in journal order, then a second run applies nothing. Returns the
 * command's own output, which names migrations and counts only.
 */
export async function checkWellnessMigrations(env: NodeJS.ProcessEnv): Promise<string[]> {
  const lines: string[] = [];
  const deps: MigrateCommandDeps = {
    out: (line) => lines.push(line),
    err: (line) => lines.push(line),
    createPool: createWellnessPool,
  };
  const tags = await readMigrationTags();

  expect(await runWellnessMigrateCommand(env, deps), lines.join("\n")).toBe(0);
  const applied = lines
    .filter((line) => line.startsWith("[migrate] applied "))
    .map((line) => line.slice("[migrate] applied ".length));
  expect(applied).toEqual(tags);

  const first = lines.length;
  expect(await runWellnessMigrateCommand(env, deps), lines.join("\n")).toBe(0);
  expect(lines.slice(first)).toEqual([
    `[migrate] somnus_wellness: ${tags.length} migrations in the image, ${tags.length} already applied`,
    `[migrate] nothing to apply; ${tags.length} of ${tags.length} applied`,
  ]);
  return lines;
}

const BINARY_COLUMNS = [
  ["devices", "device_id"],
  ["devices", "secret_hash"],
  ["devices", "user_id"],
  ["idempotency_records", "device_id"],
  ["idempotency_records", "idempotency_key"],
  ["idempotency_records", "user_id"],
  ["person_sequences", "user_id"],
] as const;

/** The MySQL error number of a rejected promise (1062 is a duplicate key). */
async function errnoOf(promise: Promise<unknown>): Promise<number | "none"> {
  try {
    await promise;
    return "none";
  } catch (error) {
    const errno = (error as { errno?: unknown }).errno;
    if (typeof errno === "number") return errno;
    throw scrubbed(error);
  }
}

/**
 * C. The id and key columns are utf8mb4_bin: ids that differ only by case are
 * two rows, and an exact repeat is a duplicate key (1062), in every primary and
 * unique key, as on the loopback MySQL. Deletes what it inserts.
 */
export async function checkBinaryKeys(pool: Pool): Promise<void> {
  const [columns] = await pool.query(
    "SELECT table_name AS t, column_name AS c, collation_name AS k FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name IN ('devices', 'idempotency_records', 'person_sequences') AND collation_name IS NOT NULL ORDER BY table_name, column_name",
  );
  expect(
    (columns as unknown as Array<{ t: string; c: string; k: string }>).map((r) => [r.t, r.c, r.k]),
  ).toEqual(BINARY_COLUMNS.map(([t, c]) => [t, c, "utf8mb4_bin"]));

  const lower = randomUUID().replace(/^[0-9]/, "a");
  const upper = lower.toUpperCase();
  const device = randomUUID().replace(/^[0-9]/, "b");
  const key = randomUUID().replace(/^[0-9]/, "c");
  const hash = "d".repeat(64);
  try {
    // person_sequences: primary key on user_id.
    await pool.query("INSERT INTO person_sequences (user_id) VALUES (?), (?)", [lower, upper]);
    expect(
      await errnoOf(pool.query("INSERT INTO person_sequences (user_id) VALUES (?)", [lower])),
    ).toBe(1062);

    // devices: primary key on device_id.
    await pool.query(
      "INSERT INTO devices (device_id, user_id, secret_hash) VALUES (?, ?, ?), (?, ?, ?)",
      [device, lower, hash, device.toUpperCase(), lower, hash],
    );
    expect(
      await errnoOf(
        pool.query("INSERT INTO devices (device_id, user_id, secret_hash) VALUES (?, ?, ?)", [
          device,
          upper,
          hash,
        ]),
      ),
    ).toBe(1062);

    // idempotency_records: primary key (user, device, key) and unique (user, position).
    const record =
      "INSERT INTO idempotency_records (user_id, device_id, idempotency_key, device_seq, position) VALUES (?, ?, ?, ?, ?)";
    await pool.query(record, [lower, device, key, 1, 1]);
    await pool.query(record, [lower, device, key.toUpperCase(), 2, 2]);
    expect(await errnoOf(pool.query(record, [lower, device, key, 3, 3]))).toBe(1062);
    expect(await errnoOf(pool.query(record, [lower, device, randomUUID(), 4, 1]))).toBe(1062);
    // The same position for an id that differs only by case is another person.
    await pool.query(record, [upper, device, key, 1, 1]);

    const [counts] = await pool.query(
      "SELECT (SELECT COUNT(*) FROM person_sequences WHERE user_id IN (?, ?)) AS people, (SELECT COUNT(*) FROM devices WHERE device_id IN (?, ?)) AS devices, (SELECT COUNT(*) FROM idempotency_records WHERE user_id IN (?, ?)) AS records",
      [lower, upper, device, device.toUpperCase(), lower, upper],
    );
    expect((counts as unknown as Array<Record<string, unknown>>)[0]).toEqual({
      people: 2,
      devices: 2,
      records: 3,
    });
  } finally {
    await pool.query("DELETE FROM idempotency_records WHERE user_id IN (?, ?)", [lower, upper]);
    await pool.query("DELETE FROM devices WHERE device_id IN (?, ?)", [
      device,
      device.toUpperCase(),
    ]);
    await pool.query("DELETE FROM person_sequences WHERE user_id IN (?, ?)", [lower, upper]);
  }
}

export const PARALLEL = 20;

export type ConcurrencyResult = {
  /** Rejections, as class and code only (expected empty: no 1213, 9007, 8022 or lock error). */
  errors: string[];
};

const scope = (id: string) => Object.freeze({ userId: id }) as PersonScope;

function request(
  device: { deviceId: string; deviceSecret: string },
  key: string,
): MiSuenoSyncRequest {
  return {
    deviceId: device.deviceId,
    deviceSecret: device.deviceSecret,
    items: [
      {
        idempotencyKey: key,
        deviceId: device.deviceId,
        deviceSeq: 1,
        kind: "test.probe",
        payload: { marker: "m" },
      },
    ],
  };
}

async function settle(
  calls: Array<Promise<{ results: Array<{ outcome: string }> }>>,
): Promise<{ outcomes: string[]; errors: string[] }> {
  const settled = await Promise.allSettled(calls);
  const outcomes: string[] = [];
  const errors: string[] = [];
  for (const result of settled) {
    if (result.status === "fulfilled") outcomes.push(...result.value.results.map((r) => r.outcome));
    else errors.push(scrubbed(result.reason).message);
  }
  return { outcomes, errors };
}

async function lastPosition(pool: Pool, id: string): Promise<number> {
  const [rows] = await pool.query(
    "SELECT last_position AS p FROM person_sequences WHERE user_id = ?",
    [id],
  );
  return Number((rows as unknown as Array<{ p: number }>)[0]?.p ?? -1);
}

async function positions(pool: Pool, id: string): Promise<number[]> {
  const [rows] = await pool.query(
    "SELECT position AS p FROM idempotency_records WHERE user_id = ? ORDER BY position",
    [id],
  );
  return (rows as unknown as Array<{ p: number }>).map((r) => Number(r.p));
}

/**
 * D. The service's own write path (SyncService) and erase (AccountService),
 * with a pool of PARALLEL connections so the transactions really overlap:
 *
 * - PARALLEL syncs for the same person, each from its own device: all applied,
 *   positions 1..PARALLEL with no gap and no repeat;
 * - PARALLEL identical syncs (same device, same idempotency key): exactly one
 *   applied, the rest replayed, one key record, one position;
 * - erase of a person with no rows, and of a person with rows, twice each.
 *
 * Any rejection fails the check, reported by class and code only.
 */
export async function checkConcurrency(pool: Pool): Promise<ConcurrencyResult> {
  const db: WellnessDb = createWellnessDb(pool);
  const applied: ProbeApplied[] = [];
  const sync = new SyncService(db, new WriteKindRegistry([probeKind("test.probe", applied)]));
  const account = new AccountService(db);
  const errors: string[] = [];

  // Same person, PARALLEL devices.
  const many = userId();
  const devices = Array.from({ length: PARALLEL }, () => ({
    deviceId: uuid4(),
    deviceSecret: deviceSecret(),
  }));
  const spread = await settle(devices.map((d) => sync.sync(scope(many), request(d, uuid4()))));
  errors.push(...spread.errors);
  expect(spread.errors).toEqual([]);
  expect(spread.outcomes).toEqual(Array.from({ length: PARALLEL }, () => "applied"));
  const sequence = Array.from({ length: PARALLEL }, (_, i) => i + 1);
  expect(await positions(pool, many)).toEqual(sequence);
  expect(
    applied
      .filter((a) => a.userId === many)
      .map((a) => a.position)
      .sort((a, b) => a - b),
  ).toEqual(sequence);
  expect(await lastPosition(pool, many)).toBe(PARALLEL);

  // Same idempotency key, PARALLEL times.
  const once = userId();
  const device = { deviceId: uuid4(), deviceSecret: deviceSecret() };
  const key = uuid4();
  const repeated = await settle(
    Array.from({ length: PARALLEL }, () => sync.sync(scope(once), request(device, key))),
  );
  errors.push(...repeated.errors);
  expect(repeated.errors).toEqual([]);
  expect(repeated.outcomes.filter((o) => o === "applied")).toHaveLength(1);
  expect(repeated.outcomes.filter((o) => o === "replayed")).toHaveLength(PARALLEL - 1);
  expect(await positions(pool, once)).toEqual([1]);
  expect(applied.filter((a) => a.userId === once)).toHaveLength(1);
  expect(await lastPosition(pool, once)).toBe(1);

  // Erase: a person with no rows, then both people above, twice each.
  for (const id of [userId(), many, once]) {
    expect(await account.erase(scope(id))).toEqual({ erased: true });
    expect(await account.erase(scope(id))).toEqual({ erased: true });
    expect(Object.values(await rowsOfPerson(pool, id)).every((n) => n === 0)).toBe(true);
  }
  return { errors };
}

/** F. The readiness probe's own query (DB_HEALTH in WellnessDbModule), on this pool. */
export async function checkReadiness(pool: Pool): Promise<void> {
  const providers = Reflect.getMetadata("providers", WellnessDbModule) as Array<{
    provide?: unknown;
    useFactory?: (pool: Pool) => DbHealth;
  }>;
  const health = providers.find((p) => p.provide === DB_HEALTH)?.useFactory;
  expect(health).toBeTypeOf("function");
  await (health as (pool: Pool) => DbHealth)(pool).ping();
}
