import {
  bigint,
  char,
  index,
  mysqlTable,
  primaryKey,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";

const userId = () => varchar("user_id", { length: 36 }).notNull();
const counter = (name: string) => bigint(name, { mode: "number", unsigned: true }).notNull();

/**
 * The receive order (ADR 0036 §4): one row per person, locked in the
 * transaction that stores a write, then advanced by 1. An integer, never a
 * date; no AUTO_INCREMENT anywhere.
 */
export const personSequences = mysqlTable("person_sequences", {
  userId: varchar("user_id", { length: 36 }).primaryKey(),
  lastPosition: counter("last_position").default(0),
});

/**
 * A person's devices (ADR 0036 §2, ADR 0035 §6). The id is the device's random
 * UUIDv4; the secret is kept only as its SHA-256; `max_device_seq` is the
 * highest deviceSeq processed for it.
 */
export const devices = mysqlTable(
  "devices",
  {
    deviceId: varchar("device_id", { length: 36 }).primaryKey(),
    userId: userId(),
    secretHash: char("secret_hash", { length: 64 }).notNull(),
    maxDeviceSeq: counter("max_device_seq").default(0),
  },
  (table) => [index("devices_user_idx").on(table.userId)],
);

/**
 * Processed keys, the last 1,000 per device (ADR 0036 §2). No kind, no payload,
 * no result and no date: only what deduplication and the receive order need.
 */
export const idempotencyRecords = mysqlTable(
  "idempotency_records",
  {
    userId: userId(),
    deviceId: varchar("device_id", { length: 36 }).notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 36 }).notNull(),
    deviceSeq: counter("device_seq"),
    position: counter("position"),
  },
  (table) => [
    primaryKey({
      name: "idempotency_records_pk",
      columns: [table.userId, table.deviceId, table.idempotencyKey],
    }),
    index("idempotency_records_device_seq_idx").on(table.userId, table.deviceId, table.deviceSeq),
    uniqueIndex("idempotency_records_position_idx").on(table.userId, table.position),
  ],
);
