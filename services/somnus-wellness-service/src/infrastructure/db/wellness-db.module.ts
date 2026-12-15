import { Global, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import type { Pool } from "mysql2/promise";
import type { WellnessConfig } from "../../config/wellness.config.js";
import { WELLNESS_CONFIG } from "../../config/wellness-config.module.js";
import { createWellnessDb, createWellnessPool, type WellnessDb } from "./wellness-db.client.js";

export const WELLNESS_POOL = Symbol("WELLNESS_POOL");
export const WELLNESS_DB = Symbol("WELLNESS_DB");
export const DB_HEALTH = Symbol("DB_HEALTH");

/** What /health/ready asks: one round trip to the database. */
export type DbHealth = { ping(): Promise<void> };

/**
 * The service's one pool on somnus_wellness. Lazy: no connection is opened
 * until a request or a readiness probe needs one (build plan §2). Closed on
 * shutdown.
 */
@Global()
@Module({
  providers: [
    {
      provide: WELLNESS_POOL,
      useFactory: (config: WellnessConfig): Pool => createWellnessPool(config),
      inject: [WELLNESS_CONFIG],
    },
    {
      provide: WELLNESS_DB,
      useFactory: (pool: Pool): WellnessDb => createWellnessDb(pool),
      inject: [WELLNESS_POOL],
    },
    {
      provide: DB_HEALTH,
      useFactory: (pool: Pool): DbHealth => ({
        async ping() {
          await pool.query("SELECT 1");
        },
      }),
      inject: [WELLNESS_POOL],
    },
  ],
  exports: [WELLNESS_POOL, WELLNESS_DB, DB_HEALTH],
})
export class WellnessDbModule implements OnApplicationShutdown {
  constructor(@Inject(WELLNESS_POOL) private readonly pool: Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
