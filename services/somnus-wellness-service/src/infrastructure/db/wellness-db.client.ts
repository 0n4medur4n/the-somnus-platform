import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import mysql, { type Pool } from "mysql2/promise";
import type { WellnessConfig } from "../../config/wellness.config.js";
import * as schema from "./schema/index.js";

export type WellnessDb = MySql2Database<typeof schema>;

type DbConfig = Pick<
  WellnessConfig,
  "WELLNESS_DATABASE_URL" | "WELLNESS_DB_POOL_SIZE" | "WELLNESS_DB_SSL"
>;

/**
 * Lazy pool: mysql2 opens no connection until the first query (build plan §2),
 * so a cold start costs nothing until a request needs the database.
 */
export function createWellnessPool(config: DbConfig): Pool {
  return mysql.createPool({
    uri: config.WELLNESS_DATABASE_URL,
    connectionLimit: config.WELLNESS_DB_POOL_SIZE,
    ...(config.WELLNESS_DB_SSL ? { ssl: { minVersion: "TLSv1.2" as const } } : {}),
  });
}

export function createWellnessDb(pool: Pool): WellnessDb {
  return drizzle(pool, { schema, mode: "default" });
}
