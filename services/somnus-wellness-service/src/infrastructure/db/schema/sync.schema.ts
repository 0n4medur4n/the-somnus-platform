import {
  bigint,
  customType,
  index,
  mysqlTable,
  primaryKey,
  uniqueIndex,
} from "drizzle-orm/mysql-core";

/**
 * Identifier and key columns compare byte for byte (utf8mb4_bin), whatever the
 * database default is: CI's MySQL 8.4 defaults to a case-insensitive
 * collation, TiDB to a binary one, and the two must behave the same. The
 * contracts refuse uppercase ids, so one id has exactly one spelling.
 */
const BINARY = "CHARACTER SET utf8mb4 COLLATE utf8mb4_bin";
/** A UUID (user, device, idempotency key), 36 characters. */
const binaryId = customType<{ data: string; driverData: string }>({
  dataType: () => `varchar(36) ${BINARY}`,
});
/** The device secret's SHA-256, 64 lowercase hex characters. */
const binaryHash = customType<{ data: string; driverData: string }>({
  dataType: () => `char(64) ${BINARY}`,
});

const userId = () => binaryId("user_id").notNull();
const counter = (name: string) => bigint(name, { mode: "number", unsigned: true }).notNull();

/**
 * The receive order (ADR 0036 §4): one row per person, locked in the
 * transaction that stores a write, then advanced by 1. An integer, never a
 * date; no AUTO_INCREMENT anywhere.
 */
export const personSequences = mysqlTable("person_sequences", {
  userId: binaryId("user_id").primaryKey(),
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
    deviceId: binaryId("device_id").primaryKey(),
    userId: userId(),
    secretHash: binaryHash("secret_hash").notNull(),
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
    deviceId: binaryId("device_id").notNull(),
    idempotencyKey: binaryId("idempotency_key").notNull(),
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
