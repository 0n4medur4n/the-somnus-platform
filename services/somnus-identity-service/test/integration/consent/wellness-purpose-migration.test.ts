import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { ACCOUNT_CONSENT_PURPOSE_KEYS, UUIDv7 } from "@somnus/api-contracts";
import type { FastifyInstance } from "fastify";
import type { Pool } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../../../src/app.module.js";
import { ACTOR_ID_HEADER } from "../../../src/common/decorators/current-actor.decorator.js";
import { UsersRepository } from "../../../src/infrastructure/db/repositories/users.repository.js";
import {
  type ConsentDb,
  createConsentDb,
  createConsentPool,
} from "../../../src/modules/consent/db/consent-db.client.js";
import { loadConsentDbConfig } from "../../../src/modules/consent/db/consent-db.config.js";
import { runConsentMigrationsUp } from "../../../src/modules/consent/db/migrate.js";
import { ConsentReceiptsRepository } from "../../../src/modules/consent/db/repositories/consent-receipts.repository.js";
import { assertDestructiveTargetAllowed } from "../../destructive-guard.js";
import { getTestDb } from "../db-test-helper.js";
import {
  columnType,
  countRows,
  dropAllConsentTables,
  migrateConsentThrough,
  readConsentJournal,
  rowFingerprints,
  runConsentDownFile,
  tableNames,
} from "./consent-support.js";

/**
 * B2 PR 4: the wellness_data_processing purpose, code only (owner decision C7:
 * never run live in B2). Against the loopback somnus_consent:
 *
 * 1. at migration 0006 (the schema live today) with this PR's code, every
 *    existing flow answers as before, and a question about the new purpose,
 *    whose value the live ENUM does not have, answers "no consent", never 500;
 * 2. the up (0007) changes no existing row (ADR 0035 test 5, checksums), only
 *    appends the value and inserts the purpose row, which is not required;
 * 3. the purpose is separate from health_data_processing in both directions;
 * 4. the down refuses while a receipt, a legal document or an audit event uses
 *    the value, and otherwise returns the schema to 0006 exactly.
 *
 * The file leaves somnus_consent fully migrated, as global-setup left it.
 */

const WELLNESS = "wellness_data_processing";
const DOWN_0007 = "0007_wellness_data_processing_purpose.down.sql";
const ENUM_0006 =
  "enum('terms_acceptance','privacy_policy_acknowledgement','health_data_processing','professional_sharing','marketing','research_participation')";
const ENUM_0007 = `${ENUM_0006.slice(0, -1)},'wellness_data_processing')`;
const ENUM_COLUMNS = [
  ["consent_audit_events", "purpose_key"],
  ["consent_purposes", "key"],
  ["consent_receipts", "purpose_key"],
  ["legal_documents", "purpose_key"],
] as const;

type JsonResponse = { statusCode: number; body: unknown };

let pool: Pool;
let db: ConsentDb;
let app: NestFastifyApplication;
let server: FastifyInstance;
const users = new UsersRepository(getTestDb());

async function inject(
  method: string,
  url: string,
  options: { actorId?: string; payload?: unknown } = {},
): Promise<JsonResponse> {
  const res = await server.inject({
    method,
    url,
    headers: {
      ...(options.actorId ? { [ACTOR_ID_HEADER]: options.actorId } : {}),
      ...(options.payload !== undefined ? { "content-type": "application/json" } : {}),
    },
    payload: options.payload !== undefined ? JSON.stringify(options.payload) : undefined,
  });
  return { statusCode: res.statusCode, body: res.body.length > 0 ? res.json() : undefined };
}

const check = (userId: string, purposeKey: string) =>
  inject("POST", "/internal/v1/consents/check", { payload: { userId, purposeKey } });

async function appliedMigrations(): Promise<number> {
  return countRows(pool, "__drizzle_migrations");
}

/** Existing data, written by the real HTTP flows: consents given, one withdrawn. */
async function seedExistingConsents(email: string): Promise<string> {
  const userId = await users.create({ email });
  for (const purposeKey of ["terms_acceptance", "privacy_policy_acknowledgement"]) {
    expect(
      (await inject("POST", "/v1/consents", { actorId: userId, payload: { purposeKey } }))
        .statusCode,
    ).toBe(201);
  }
  const health = await inject("POST", "/v1/consents", {
    actorId: userId,
    payload: { purposeKey: "health_data_processing", source: "morpheo-assessment" },
  });
  expect(health.statusCode).toBe(201);
  const marketing = await inject("POST", "/v1/consents", {
    actorId: userId,
    payload: { purposeKey: "marketing" },
  });
  const marketingId = (marketing.body as { id: string }).id;
  expect(
    (await inject("POST", `/v1/consents/${marketingId}/withdraw`, { actorId: userId, payload: {} }))
      .statusCode,
  ).toBe(204);
  return userId;
}

beforeAll(async () => {
  const config = loadConsentDbConfig(process.env);
  assertDestructiveTargetAllowed(config.CONSENT_DATABASE_URL, "consent");
  pool = createConsentPool(config);
  db = createConsentDb(pool);
  await dropAllConsentTables(pool);
  await migrateConsentThrough(db, 6);

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  server = app.getHttpAdapter().getInstance();
});

afterAll(async () => {
  await app.close();
  // Back to the state global-setup leaves for the other files.
  await dropAllConsentTables(pool);
  await runConsentMigrationsUp(db);
  await pool.end();
});

describe("at migration 0006, the live schema, with this PR's code", () => {
  let userId: string;

  beforeAll(async () => {
    userId = await seedExistingConsents(`wellness-0006-${UUIDv7()}@example.com`);
  });

  it("the database really is at 0006: seven migrations, and no ENUM has the new value", async () => {
    expect(await appliedMigrations()).toBe(7);
    for (const [table, column] of ENUM_COLUMNS) {
      expect(await columnType(pool, table, column)).toBe(ENUM_0006);
    }
  });

  it("the consent check for wellness_data_processing answers no consent, not an error", async () => {
    const res = await check(userId, WELLNESS);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ consented: false, withdrawn: false });
  });

  it("existing checks answer as before", async () => {
    expect((await check(userId, "health_data_processing")).body).toEqual({
      consented: true,
      withdrawn: false,
    });
    expect((await check(userId, "marketing")).body).toEqual({ consented: false, withdrawn: true });
    expect((await check(userId, "research_participation")).body).toEqual({
      consented: false,
      withdrawn: false,
    });
  });

  it("the status list is the same six purposes, in the same order", async () => {
    const res = await inject("GET", "/v1/consents/current", { actorId: userId });
    expect(res.statusCode).toBe(200);
    const purposes = (res.body as { purposes: Array<{ purposeKey: string; consented: boolean }> })
      .purposes;
    expect(purposes.map((p) => p.purposeKey)).toEqual([...ACCOUNT_CONSENT_PURPOSE_KEYS]);
    expect(purposes.filter((p) => p.consented).map((p) => p.purposeKey)).toEqual([
      "terms_acceptance",
      "privacy_policy_acknowledgement",
      "health_data_processing",
    ]);
  });

  it("the current legal documents are the same six", async () => {
    const res = await inject("GET", "/v1/legal-documents/current?locale=es");
    expect(res.statusCode).toBe(200);
    const documents = (res.body as { documents: Array<{ purposeKey: string }> }).documents;
    expect(documents.map((d) => d.purposeKey)).toEqual([...ACCOUNT_CONSENT_PURPOSE_KEYS]);
  });

  it("the signed records list only what was signed", async () => {
    const res = await inject("GET", "/v1/consents/receipts", { actorId: userId });
    expect(res.statusCode).toBe(200);
    const keys = (res.body as { receipts: Array<{ purposeKey: string }> }).receipts
      .map((r) => r.purposeKey)
      .sort();
    expect(keys).toEqual([
      "health_data_processing",
      "marketing",
      "privacy_policy_acknowledgement",
      "terms_acceptance",
    ]);
  });

  it("giving wellness_data_processing is refused with 404 (no legal document), stores nothing", async () => {
    const before = await rowFingerprints(pool);
    const res = await inject("POST", "/v1/consents", {
      actorId: userId,
      payload: { purposeKey: WELLNESS },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body).toMatchObject({ error: { code: "NOT_FOUND" } });
    expect((await rowFingerprints(pool)).sums).toEqual(before.sums);
  });
});

describe("the up, 0007 (ADR 0035 test 5: insert-only)", () => {
  let before: Awaited<ReturnType<typeof rowFingerprints>>;
  let userId: string;

  beforeAll(async () => {
    userId = await seedExistingConsents(`wellness-up-${UUIDv7()}@example.com`);
    before = await rowFingerprints(pool);
    await runConsentMigrationsUp(db);
  });

  it("Drizzle applies 0007 on a database at 0006: its journal entry is the newest", async () => {
    expect(await appliedMigrations()).toBe(8);
    const journal = await readConsentJournal();
    const [rows] = await pool.query(
      "SELECT created_at AS c FROM `__drizzle_migrations` ORDER BY created_at DESC LIMIT 1",
    );
    expect(Number((rows as unknown as Array<{ c: string }>)[0]?.c)).toBe(
      journal.entries.at(-1)?.when,
    );
  });

  it("appends the value at the end of the ENUM of the four tables", async () => {
    for (const [table, column] of ENUM_COLUMNS) {
      expect(await columnType(pool, table, column)).toBe(ENUM_0007);
    }
  });

  it("every row that existed is byte for byte the same", async () => {
    expect((await rowFingerprints(pool, before.ids)).sums).toEqual(before.sums);
  });

  it("adds exactly one row anywhere: the purpose, not required, with no legal document", async () => {
    const after = await rowFingerprints(pool);
    for (const [table, ids] of Object.entries(after.ids)) {
      const added = ids.filter((id) => !before.ids[table]?.includes(id));
      expect(added.length, table).toBe(table === "consent_purposes" ? 1 : 0);
    }
    const [rows] = await pool.query(
      "SELECT `key`, is_required AS required FROM consent_purposes WHERE `key` = ?",
      [WELLNESS],
    );
    expect(rows).toEqual([{ key: WELLNESS, required: 0 }]);
    expect(await countRows(pool, "consent_purposes", "is_required = 1")).toBe(3);
    expect(await countRows(pool, "legal_documents", `purpose_key = '${WELLNESS}'`)).toBe(0);
  });

  it("existing flows still answer as before, and the new purpose still means no consent", async () => {
    expect((await check(userId, "health_data_processing")).body).toEqual({
      consented: true,
      withdrawn: false,
    });
    expect((await check(userId, "marketing")).body).toEqual({ consented: false, withdrawn: true });
    expect((await check(userId, WELLNESS)).body).toEqual({ consented: false, withdrawn: false });
    const status = await inject("GET", "/v1/consents/current", { actorId: userId });
    expect(
      (status.body as { purposes: Array<{ purposeKey: string }> }).purposes.map(
        (p) => p.purposeKey,
      ),
    ).toEqual([...ACCOUNT_CONSENT_PURPOSE_KEYS]);
    expect(
      (await inject("POST", "/v1/consents", { actorId: userId, payload: { purposeKey: WELLNESS } }))
        .statusCode,
    ).toBe(404);
  });
});

describe("separate from health_data_processing (ADR 0035 §2)", () => {
  it("granting health never grants wellness, and a wellness receipt never grants health", async () => {
    const userId = await users.create({ email: `wellness-separate-${UUIDv7()}@example.com` });
    await inject("POST", "/v1/consents", {
      actorId: userId,
      payload: { purposeKey: "health_data_processing", source: "morpheo-assessment" },
    });
    expect((await check(userId, WELLNESS)).body).toEqual({ consented: false, withdrawn: false });

    const other = await users.create({ email: `wellness-only-${UUIDv7()}@example.com` });
    // A receipt written straight through the repository: there is no legal
    // document for the purpose yet, so the HTTP route cannot make one.
    const receiptId = await new ConsentReceiptsRepository(db).create({
      userId: other as UUIDv7,
      purposeKey: WELLNESS,
      legalDocumentVersionId: UUIDv7(),
      source: "test",
    });
    try {
      expect((await check(other, WELLNESS)).body).toEqual({ consented: true, withdrawn: false });
      expect((await check(other, "health_data_processing")).body).toEqual({
        consented: false,
        withdrawn: false,
      });
    } finally {
      await pool.query("DELETE FROM consent_receipts WHERE id = ?", [receiptId]);
    }
  });
});

describe("the down refuses while the value is in use, and otherwise restores 0006", () => {
  it.each([
    [
      "a consent receipt",
      "INSERT INTO consent_receipts (id, user_id, purpose_key, legal_document_version_id, source) VALUES (?, ?, 'wellness_data_processing', ?, 'test')",
      "consent_receipts",
      2,
    ],
    [
      "a legal document",
      // A bare test row in the loopback database: no legal text, no version.
      "INSERT INTO legal_documents (id, purpose_key, name) VALUES (?, 'wellness_data_processing', 'test fixture')",
      "legal_documents",
      0,
    ],
    [
      "a consent audit event",
      "INSERT INTO consent_audit_events (id, event_type, user_id, purpose_key) VALUES (?, 'consent.receipt.recorded', ?, 'wellness_data_processing')",
      "consent_audit_events",
      1,
    ],
  ] as const)(
    "refuses, and changes nothing, while %s uses the value",
    async (what, insert, table, extraIds) => {
      const id = UUIDv7();
      await pool.query(insert, [id, ...Array.from({ length: extraIds }, () => UUIDv7())]);
      const before = await rowFingerprints(pool);
      try {
        await expect(runConsentDownFile(pool, DOWN_0007)).rejects.toThrow(
          `${what} uses wellness_data_processing`,
        );
        expect((await rowFingerprints(pool)).sums).toEqual(before.sums);
        for (const [t, column] of ENUM_COLUMNS)
          expect(await columnType(pool, t, column)).toBe(ENUM_0007);
      } finally {
        await pool.query(`DELETE FROM \`${table}\` WHERE id = ?`, [id]);
      }
    },
  );

  it("with no row using it, returns the four ENUMs and the purpose rows to 0006 exactly", async () => {
    // Every row but the purpose row, fingerprinted before the down.
    const all = (await rowFingerprints(pool)).ids;
    const [purpose] = await pool.query("SELECT id FROM consent_purposes WHERE `key` = ?", [
      WELLNESS,
    ]);
    const purposeIds = (purpose as unknown as Array<{ id: string }>).map((row) => row.id);
    expect(purposeIds).toHaveLength(1);
    const kept = {
      ...all,
      consent_purposes: (all["consent_purposes"] ?? []).filter((id) => !purposeIds.includes(id)),
    };
    const before = await rowFingerprints(pool, kept);

    await runConsentDownFile(pool, DOWN_0007);

    for (const [table, column] of ENUM_COLUMNS) {
      expect(await columnType(pool, table, column)).toBe(ENUM_0006);
    }
    expect(await countRows(pool, "consent_purposes", `\`key\` = '${WELLNESS}'`)).toBe(0);
    expect(await tableNames(pool)).not.toContain("__down_0007_guard");
    // Only the purpose row is gone: every other row, in every table, is byte for byte the same.
    expect((await rowFingerprints(pool)).sums).toEqual(before.sums);
  });
});
