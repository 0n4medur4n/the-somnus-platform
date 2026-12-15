import { randomBytes, randomUUID } from "node:crypto";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import type { Pool } from "mysql2/promise";
import { z } from "zod";
import { AppModule } from "../../../src/app.module.js";
import { CORRELATION_LOGGER } from "../../../src/common/interceptors/correlation.interceptor.js";
import { loadWellnessConfig } from "../../../src/config/wellness.config.js";
import type { PersonScope } from "../../../src/domain/person-scope.js";
import { WriteKindRegistry } from "../../../src/domain/write-kinds.js";
import type { WellnessExecutor } from "../../../src/infrastructure/db/executor.js";
import { runWellnessMigrationsUp } from "../../../src/infrastructure/db/migrate.js";
import { IdempotencyRepository } from "../../../src/infrastructure/db/repositories/idempotency.repository.js";
import {
  createWellnessDb,
  createWellnessPool,
  type WellnessDb,
} from "../../../src/infrastructure/db/wellness-db.client.js";
import { SomnusLogger } from "../../../src/infrastructure/logger/somnus.logger.js";
import { createWellnessLogger } from "../../../src/infrastructure/logger/wellness-logger.js";
import { ACTOR_ID_HEADER } from "../../../src/modules/mi-sueno/actor.js";
import { TEST_ACCOUNTS_ENV } from "../../../src/modules/mi-sueno/test-account.gate.js";
import { type WellnessWriteKind, WRITE_KINDS } from "../../../src/modules/mi-sueno/write-kinds.js";

/**
 * Test-only support. Nothing under test/ is compiled into the service
 * (tsconfig includes src/ only; test/unit/production-kinds.test.ts proves it),
 * so the kinds below can never be reached from the production build.
 */

/** A UUIDv7 user id, as identity issues them. */
export function userId(): string {
  const hex = randomBytes(16).toString("hex");
  const time = Date.now().toString(16).padStart(12, "0");
  const variant = ((Number.parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16);
  return `${time.slice(0, 8)}-${time.slice(8, 12)}-7${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** A UUIDv4 (device ids and idempotency keys, ADR 0036 conflict 8). */
export const uuid4 = (): string => randomUUID();

/** A device secret: 32 random bytes, base64url, 43 characters. */
export const deviceSecret = (): string => randomBytes(32).toString("base64url");

/** What a test kind saw when it was applied, in apply order. */
export type ProbeApplied = {
  kind: string;
  userId: string;
  marker: string;
  position: number;
  /** How many of the person's writes were already recorded when this one applied. */
  visibleBefore: number;
};

/**
 * A test-only write kind. It stores nothing of its own; it records, in memory,
 * the position it was given and how many earlier writes of the person it could
 * see, which is what ADR 0036 test 7 needs.
 */
export function probeKind(kind: string, applied: ProbeApplied[]): WellnessWriteKind {
  return {
    kind,
    payload: z.object({ marker: z.string().max(64) }).strict(),
    async apply(tx: WellnessExecutor, scope: PersonScope, payload: unknown, position: number) {
      const { marker } = payload as { marker: string };
      const visibleBefore = (await new IdempotencyRepository(tx).list(scope)).length;
      applied.push({ kind, userId: scope.userId, marker, position, visibleBefore });
    },
  };
}

export type Harness = {
  app: NestFastifyApplication;
  /** Every log line the service wrote, at debug level. */
  lines: string[];
  applied: ProbeApplied[];
  close(): Promise<void>;
};

/**
 * The real AppModule against the loopback database, with the test-account list
 * set (or left out with `undefined`), the given test kinds registered, and a
 * logger at debug level that captures every line.
 */
export async function buildApp(options: {
  testAccounts: string | undefined;
  kinds?: ReadonlyArray<string>;
}): Promise<Harness> {
  const lines: string[] = [];
  const applied: ProbeApplied[] = [];
  const config = loadWellnessConfig(process.env);
  const logger = createWellnessLogger(
    { ...config, LOG_LEVEL: "debug", LOG_FORMAT: "json" },
    (line) => lines.push(line),
  );
  SomnusLogger.replaceGlobalLogger(logger);

  const previous = process.env[TEST_ACCOUNTS_ENV];
  if (options.testAccounts === undefined) delete process.env[TEST_ACCOUNTS_ENV];
  else process.env[TEST_ACCOUNTS_ENV] = options.testAccounts;
  try {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(CORRELATION_LOGGER)
      .useValue(logger)
      .overrideProvider(WRITE_KINDS)
      .useValue(new WriteKindRegistry((options.kinds ?? []).map((k) => probeKind(k, applied))))
      .compile();
    const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), {
      logger: new SomnusLogger(),
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    return { app, lines, applied, close: () => app.close() };
  } finally {
    if (previous === undefined) delete process.env[TEST_ACCOUNTS_ENV];
    else process.env[TEST_ACCOUNTS_ENV] = previous;
  }
}

export type Item = {
  idempotencyKey: string;
  deviceSeq: number;
  kind: string;
  payload: Record<string, unknown>;
};

export type Device = { deviceId: string; deviceSecret: string };

export const newDevice = (): Device => ({ deviceId: uuid4(), deviceSecret: deviceSecret() });

export function item(deviceSeq: number, kind = "test.probe", marker = "m"): Item {
  return { idempotencyKey: uuid4(), deviceSeq, kind, payload: { marker } };
}

export async function sync(
  app: NestFastifyApplication,
  actor: string,
  device: Device,
  items: Item[],
) {
  return app.inject({
    method: "POST",
    url: "/internal/v1/mi-sueno/sync",
    headers: { [ACTOR_ID_HEADER]: actor },
    payload: {
      deviceId: device.deviceId,
      deviceSecret: device.deviceSecret,
      items: items.map((i) => ({ ...i, deviceId: device.deviceId })),
    },
  });
}

export async function state(app: NestFastifyApplication, actor: string, deviceId: string) {
  return app.inject({
    method: "GET",
    url: `/internal/v1/mi-sueno/state?deviceId=${deviceId}`,
    headers: { [ACTOR_ID_HEADER]: actor },
  });
}

export async function erase(app: NestFastifyApplication, actor: string) {
  return app.inject({
    method: "POST",
    url: "/internal/v1/mi-sueno/erase",
    headers: { [ACTOR_ID_HEADER]: actor },
  });
}

export async function deviceStatus(app: NestFastifyApplication, device: Device) {
  return app.inject({
    method: "POST",
    url: "/internal/v1/mi-sueno/devices/status",
    payload: device,
  });
}

/** A pool and a Drizzle handle on the loopback database, migrated up. */
export async function openDatabase(): Promise<{ pool: Pool; db: WellnessDb }> {
  const pool = createWellnessPool(loadWellnessConfig(process.env));
  const db = createWellnessDb(pool);
  await runWellnessMigrationsUp(db);
  return { pool, db };
}

/** Rows of one person in every table of the database, read from information_schema. */
export async function rowsOfPerson(pool: Pool, user: string): Promise<Record<string, number>> {
  const [tables] = await pool.query(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name <> '__drizzle_migrations' ORDER BY table_name",
  );
  const counts: Record<string, number> = {};
  for (const { name } of tables as unknown as Array<{ name: string }>) {
    const [rows] = await pool.query(`SELECT COUNT(*) AS n FROM \`${name}\` WHERE user_id = ?`, [
      user,
    ]);
    counts[name] = Number((rows as unknown as Array<{ n: number }>)[0]?.n);
  }
  return counts;
}
