import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { createLogger, type Logger } from "@somnus/observability";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { applyHardening } from "../../src/bootstrap/harden.js";
import { CORRELATION_LOGGER } from "../../src/common/interceptors/correlation.interceptor.js";
import { loadEdgeConfig } from "../../src/config/edge-config.js";
import { ACTOR_ID_HEADER } from "../../src/infrastructure/internal-clients/headers.js";
import { IDENTITY_CLIENT } from "../../src/infrastructure/internal-clients/internal-clients.module.js";
import { NON_CANONICAL_ACTOR_LOG } from "../../src/modules/mi-sueno/mi-sueno.gates.js";
import { WELLNESS_CLIENT } from "../../src/modules/mi-sueno/mi-sueno.service.js";
import {
  MI_SUENO_LOGGER,
  MI_SUENO_TEST_ACCOUNTS_ENV,
  WELLNESS_AUDIENCE_ENV,
  WELLNESS_BASE_URL_ENV,
} from "../../src/modules/mi-sueno/mi-sueno.settings.js";
import { clearAuthEmulator, clearFirestoreEmulator, signUpTestUser } from "../support/emulator.js";
import { makeFakeIdentityClient, type RecordedRequest } from "../support/fake-identity.js";
import { FakeWellness } from "../support/fake-wellness.js";

// In `gcp` auth mode the edge mints a Google OIDC token per downstream audience.
// Here that token names its audience, so the fake wellness server can show which
// audience the edge asked for.
vi.mock("@somnus/cloud-run-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@somnus/cloud-run-client")>();
  return {
    ...actual,
    createGoogleTokenProvider: async (options: { audience: string }) => ({
      getIdToken: async () => `oidc-for:${options.audience}`,
    }),
  };
});

/** Somnus user ids as identity issues them: lowercase UUIDv7. */
const LISTED = "019b2c4e-0000-7000-8000-00000000000a";
const LISTED_TOO = "019b2c4e-0000-7000-8000-00000000000b";
const NOT_LISTED = "019b2c4e-0000-7000-8000-00000000000c";
/** A listed account whose id identity would (hypothetically) return in uppercase. */
const LISTED_UPPER_SOURCE = "019b2c4e-0000-7000-8000-0000000000ad";

const AUDIENCE = "https://wellness.example.test";
const DEVICE = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const KEY = "0a1b2c3d-4e5f-4a6b-8c7d-8e9f0a1b2c3d";
const SECRET = "Q2xhdmUtZGUtcHJ1ZWJhLW5vLWVzLXVuLXNlY3JldG8";
const PAYLOAD_MARKER = "payload-text-that-must-never-be-logged";
const SYNC_BODY = {
  deviceId: DEVICE,
  deviceSecret: SECRET,
  items: [
    {
      idempotencyKey: KEY,
      deviceId: DEVICE,
      deviceSeq: 1,
      kind: "diary.entry",
      payload: { note: PAYLOAD_MARKER },
    },
  ],
};
const SYNC_ANSWER = {
  results: [{ idempotencyKey: KEY, outcome: "refused", code: "UNKNOWN_KIND" }],
  deviceHighWater: 1,
};
const WELLNESS_INTERNALS = "wellness-internal-detail-never-shown";

type Signed = { cookie: string; csrf: string };
type Booted = { app: NestFastifyApplication; server: FastifyInstance; logs: string[] };

const MI_SUENO_ENV_KEYS = [
  WELLNESS_BASE_URL_ENV,
  WELLNESS_AUDIENCE_ENV,
  MI_SUENO_TEST_ACCOUNTS_ENV,
  "INTERNAL_AUTH_MODE",
  "INTERNAL_TIMEOUT_MS",
] as const;

describe("Mi Sueño edge module (ADR 0034 §2 and §8, ADR 0035 §2; B2 PR 5)", () => {
  const wellness = new FakeWellness();
  let wellnessUrl = "";
  const savedEnv: Record<string, string | undefined> = {};

  /** Firebase uid -> Somnus user id, as identity's resolve answers. */
  const users = new Map<string, string>();
  /** Somnus user ids with wellness_data_processing granted. */
  const consented = new Set<string>();
  const identity = makeFakeIdentityClient((req) => answerIdentity(req));
  const identityRequests: RecordedRequest[] = identity.requests;

  function answerIdentity(req: RecordedRequest) {
    const body = req.body === undefined ? {} : (JSON.parse(req.body) as Record<string, string>);
    if (req.path === "/internal/v1/users/resolve") {
      const userId = users.get(body["providerUserId"] ?? "");
      if (userId === undefined) {
        return {
          status: 404,
          body: { error: { code: "NOT_FOUND", message: "x", correlationId: "x" } },
        };
      }
      return {
        status: 200,
        body: { userId, email: "person@example.com", locale: "es", status: "active" },
      };
    }
    if (req.path === "/internal/v1/consents/check") {
      expect(body["purposeKey"]).toBe("wellness_data_processing");
      return {
        status: 200,
        body: { consented: consented.has(body["userId"] ?? ""), withdrawn: false },
      };
    }
    if (req.path === "/v1/legal-documents/current") return { status: 200, body: { documents: [] } };
    return {
      status: 404,
      body: { error: { code: "NOT_FOUND", message: "x", correlationId: "x" } },
    };
  }

  async function boot(
    env: Partial<Record<(typeof MI_SUENO_ENV_KEYS)[number], string>>,
  ): Promise<Booted> {
    for (const key of MI_SUENO_ENV_KEYS) delete process.env[key];
    for (const [key, value] of Object.entries(env)) process.env[key] = value;
    const logs: string[] = [];
    const logger: Logger = createLogger({
      service: { name: "somnus-edge-api", env: "test", version: "0", commit: "test" },
      correlationId: "test",
      level: "debug",
      write: (line: string) => logs.push(line),
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(IDENTITY_CLIENT)
      .useValue(identity.client)
      .overrideProvider(CORRELATION_LOGGER)
      .useValue(logger)
      .overrideProvider(MI_SUENO_LOGGER)
      .useValue(logger)
      .compile();
    const app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter({ bodyLimit: loadEdgeConfig(process.env).BODY_LIMIT_BYTES }),
    );
    await applyHardening(app, loadEdgeConfig(process.env));
    await app.init();
    const server = app.getHttpAdapter().getInstance();
    await server.ready();
    return { app, server, logs };
  }

  const ON = () => ({
    [WELLNESS_BASE_URL_ENV]: wellnessUrl,
    [WELLNESS_AUDIENCE_ENV]: AUDIENCE,
    [MI_SUENO_TEST_ACCOUNTS_ENV]: `${LISTED},${LISTED_TOO},${LISTED_UPPER_SOURCE}`,
    INTERNAL_AUTH_MODE: "gcp",
    INTERNAL_TIMEOUT_MS: "300",
  });

  /** A real session for a person, through the Auth and Firestore emulators. */
  async function signIn(
    server: FastifyInstance,
    email: string,
    somnusUserId: string,
  ): Promise<Signed> {
    const { idToken, uid } = await signUpTestUser(email);
    users.set(uid, somnusUserId);
    const res = await server.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ idToken }),
    });
    expect(res.statusCode).toBe(201);
    const cookie = (res.cookies as Array<{ name: string; value: string }>)
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    return { cookie, csrf: (res.json() as { csrfToken: string }).csrfToken };
  }

  function config(server: FastifyInstance, who?: Signed, headers: Record<string, string> = {}) {
    return server.inject({
      method: "GET",
      url: "/v1/mi-sueno/config",
      headers: { ...(who ? { cookie: who.cookie } : {}), ...headers },
    });
  }
  function state(server: FastifyInstance, who?: Signed, headers: Record<string, string> = {}) {
    return server.inject({
      method: "GET",
      url: `/v1/mi-sueno/state?deviceId=${DEVICE}`,
      headers: { ...(who ? { cookie: who.cookie } : {}), ...headers },
    });
  }
  function sync(
    server: FastifyInstance,
    who?: Signed,
    headers: Record<string, string> = {},
    body: unknown = SYNC_BODY,
  ) {
    return server.inject({
      method: "POST",
      url: "/v1/mi-sueno/sync",
      headers: {
        "content-type": "application/json",
        ...(who ? { cookie: who.cookie, "x-csrf-token": who.csrf } : {}),
        ...headers,
      },
      payload: JSON.stringify(body),
    });
  }

  /** What a route that does not exist answers, for the same method and session. */
  async function unknownRoute(server: FastifyInstance, method: "GET" | "POST", who?: Signed) {
    return server.inject({
      method,
      url: "/v1/no-such-route",
      headers: {
        ...(method === "POST" ? { "content-type": "application/json" } : {}),
        ...(who
          ? { cookie: who.cookie, ...(method === "POST" ? { "x-csrf-token": who.csrf } : {}) }
          : {}),
      },
      ...(method === "POST" ? { payload: JSON.stringify(SYNC_BODY) } : {}),
    });
  }

  /** The response a caller can see, without the per-request parts (date, correlation id). */
  function visible(res: LightMyRequestResponse) {
    const headers = { ...res.headers };
    delete headers["date"];
    delete headers["x-correlation-id"];
    delete headers["content-length"];
    const body = res.json() as { error: Record<string, unknown> };
    return { status: res.statusCode, headers, body };
  }

  async function expectSameAsUnknownRoute(server: FastifyInstance, who?: Signed) {
    for (const [method, call] of [
      ["GET", () => config(server, who)],
      ["GET", () => state(server, who)],
      ["POST", () => sync(server, who)],
    ] as const) {
      const res = await call();
      // Without a session a POST meets the global CSRF check first (403), on
      // a route that does not exist just the same: equal is what matters.
      if (who !== undefined || method === "GET") expect(res.statusCode).toBe(404);
      expect(visible(res)).toEqual(visible(await unknownRoute(server, method, who)));
    }
  }

  beforeAll(async () => {
    for (const key of MI_SUENO_ENV_KEYS) savedEnv[key] = process.env[key];
    wellnessUrl = await wellness.start();
  });

  afterAll(async () => {
    await wellness.stop();
    for (const key of MI_SUENO_ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  beforeEach(async () => {
    await clearAuthEmulator();
    await clearFirestoreEmulator();
    users.clear();
    consented.clear();
    wellness.requests.length = 0;
    identityRequests.length = 0;
    wellness.answer = () => ({ status: 500 });
  });

  describe("off: every route is the 404 of a route that does not exist, and wellness is never called", () => {
    const variants: Array<[string, () => Record<string, string>]> = [
      ["none of the new variables set", () => ({})],
      [
        "the URL and audience, but no list",
        () => ({ [WELLNESS_BASE_URL_ENV]: wellnessUrl, [WELLNESS_AUDIENCE_ENV]: AUDIENCE }),
      ],
      ["the list is the literal off", () => ({ ...ON(), [MI_SUENO_TEST_ACCOUNTS_ENV]: "off" })],
      ["the list is empty", () => ({ ...ON(), [MI_SUENO_TEST_ACCOUNTS_ENV]: "" })],
      [
        "the list is malformed",
        () => ({ ...ON(), [MI_SUENO_TEST_ACCOUNTS_ENV]: `${LISTED},person@example.com` }),
      ],
      ["no URL", () => ({ ...ON(), [WELLNESS_BASE_URL_ENV]: "" })],
      ["no audience", () => ({ ...ON(), [WELLNESS_AUDIENCE_ENV]: "" })],
      ["the URL is not a URL", () => ({ ...ON(), [WELLNESS_BASE_URL_ENV]: "not a url" })],
    ];

    it.each(variants)("%s", async (_name, env) => {
      const booted = await boot(env());
      try {
        const person = await signIn(booted.server, "listed@example.com", LISTED);
        consented.add(LISTED);
        await expectSameAsUnknownRoute(booted.server, person);
        await expectSameAsUnknownRoute(booted.server);
        expect(wellness.requests).toHaveLength(0);
        expect(identityRequests.some((r) => r.path === "/internal/v1/consents/check")).toBe(false);
        expect(booted.app.get(WELLNESS_CLIENT, { strict: false })).toBeNull();
      } finally {
        await booted.app.close();
      }
    });

    it("a malformed list writes exactly one error line, and it holds no value from the list", async () => {
      const booted = await boot({
        ...ON(),
        [MI_SUENO_TEST_ACCOUNTS_ENV]: `${LISTED},person@example.com`,
      });
      try {
        const errors = booted.logs.filter((line) => JSON.parse(line).level === "error");
        expect(errors).toHaveLength(1);
        expect(errors[0]).toContain("MI_SUENO_TEST_ACCOUNTS is malformed");
        for (const line of booted.logs) {
          expect(line).not.toContain(LISTED);
          expect(line).not.toContain("person@example.com");
        }
      } finally {
        await booted.app.close();
      }
    });

    it("with none of the new variables, the existing routes answer as before", async () => {
      const booted = await boot({});
      try {
        expect(
          (await booted.server.inject({ method: "GET", url: "/health/live" })).statusCode,
        ).toBe(200);
        const docs = await booted.server.inject({
          method: "GET",
          url: "/v1/legal-documents/current",
        });
        expect(docs.statusCode).toBe(200);
        expect(docs.json()).toEqual({ documents: [] });
        expect((await booted.server.inject({ method: "GET", url: "/v1/me" })).statusCode).toBe(401);
        const person = await signIn(booted.server, "existing@example.com", NOT_LISTED);
        const consent = await booted.server.inject({
          method: "POST",
          url: "/v1/consents",
          headers: { "content-type": "application/json", cookie: person.cookie },
          payload: JSON.stringify({ purposeKey: "marketing" }),
        });
        expect(consent.statusCode).toBe(403); // CSRF, exactly as before
        expect(booted.logs.filter((line) => JSON.parse(line).level === "error")).toHaveLength(0);
        expect(wellness.requests).toHaveLength(0);
      } finally {
        await booted.app.close();
      }
    });
  });

  describe("granting wellness_data_processing through the edge", () => {
    it("identity answering 404 (purpose not seeded yet) is a 404 for the person, never a 500", async () => {
      const booted = await boot({});
      try {
        const person = await signIn(booted.server, "grant@example.com", LISTED);
        const res = await booted.server.inject({
          method: "POST",
          url: "/v1/consents",
          headers: {
            "content-type": "application/json",
            cookie: person.cookie,
            "x-csrf-token": person.csrf,
          },
          payload: JSON.stringify({ purposeKey: "wellness_data_processing" }),
        });
        expect(identityRequests.some((r) => r.method === "POST" && r.path === "/v1/consents")).toBe(
          true,
        );
        expect(res.statusCode).toBe(404);
        expect((res.json() as { error: { code: string } }).error.code).toBe("NOT_FOUND");
      } finally {
        await booted.app.close();
      }
    });
  });

  describe("on", () => {
    let booted: Booted;
    let server: FastifyInstance;

    beforeAll(async () => {
      booted = await boot(ON());
      server = booted.server;
    });

    afterAll(async () => {
      await booted.app.close();
    });

    it("without a session: 401, and nothing is called", async () => {
      for (const res of [await config(server), await state(server)]) {
        expect(res.statusCode).toBe(401);
        expect((res.json() as { error: { code: string } }).error.code).toBe("UNAUTHENTICATED");
      }
      expect(wellness.requests).toHaveLength(0);
    });

    it("an account not on the list: 404 like an unknown route, before consent, without calling wellness", async () => {
      const person = await signIn(server, "unlisted@example.com", NOT_LISTED);
      consented.add(NOT_LISTED);
      await expectSameAsUnknownRoute(server, person);
      expect(wellness.requests).toHaveLength(0);
      expect(identityRequests.some((r) => r.path === "/internal/v1/consents/check")).toBe(false);
    });

    it("an id that is not lowercase is not folded to fit the list: 404, wellness never called", async () => {
      const person = await signIn(server, "upper@example.com", LISTED_UPPER_SOURCE.toUpperCase());
      consented.add(LISTED_UPPER_SOURCE.toUpperCase());
      consented.add(LISTED_UPPER_SOURCE);
      await expectSameAsUnknownRoute(server, person);
      expect(wellness.requests).toHaveLength(0);
    });

    it.each([
      ["in uppercase", LISTED_UPPER_SOURCE.toUpperCase()],
      ["in mixed case", "019b2c4e-0000-7000-8000-0000000000Ad"],
    ])(
      "an id that is %s writes exactly one error line per request, naming no id or person",
      async (_name, id) => {
        const person = await signIn(server, "noncanonical@example.com", id);
        consented.add(id);
        booted.logs.length = 0;
        const res = await state(server, person);
        expect(res.statusCode).toBe(404);

        const errors = booted.logs.filter((line) => JSON.parse(line).level === "error");
        expect(errors).toHaveLength(1);
        const line = JSON.parse(errors[0] ?? "{}") as Record<string, unknown>;
        expect(line["message"]).toBe(NON_CANONICAL_ACTOR_LOG);
        expect(line["data"]).toBeUndefined();
        for (const raw of booted.logs) {
          expect(raw).not.toContain(id);
          expect(raw.toLowerCase()).not.toContain(id.toLowerCase());
          expect(raw).not.toContain("noncanonical@example.com");
        }
        expect(wellness.requests).toHaveLength(0);
      },
    );

    it("an unlisted account is the normal case and writes no error line", async () => {
      const person = await signIn(server, "unlisted-quiet@example.com", NOT_LISTED);
      booted.logs.length = 0;
      expect((await state(server, person)).statusCode).toBe(404);
      expect(booted.logs.filter((line) => JSON.parse(line).level === "error")).toHaveLength(0);
      for (const raw of booted.logs) expect(raw).not.toContain(NOT_LISTED);
    });

    it("listed without consent: 412 CONSENT_REQUIRED on every route, wellness never called", async () => {
      const person = await signIn(server, "noconsent@example.com", LISTED);
      for (const res of [
        await config(server, person),
        await state(server, person),
        await sync(server, person),
      ]) {
        expect(res.statusCode).toBe(412);
        expect((res.json() as { error: { code: string } }).error.code).toBe("CONSENT_REQUIRED");
      }
      expect(wellness.requests).toHaveLength(0);
    });

    it("a withdrawal fails the very next request", async () => {
      const person = await signIn(server, "withdraws@example.com", LISTED_TOO);
      consented.add(LISTED_TOO);
      wellness.answer = () => ({ status: 200, body: { deviceHighWater: 0 } });
      expect((await state(server, person)).statusCode).toBe(200);
      consented.delete(LISTED_TOO);
      const next = await state(server, person);
      expect(next.statusCode).toBe(412);
      expect(wellness.requests).toHaveLength(1);
    });

    it("listed with consent: config answers on, from the edge alone", async () => {
      const person = await signIn(server, "config@example.com", LISTED);
      consented.add(LISTED);
      const res = await config(server, person);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ enabled: true });
      expect(wellness.requests).toHaveLength(0);
    });

    it("state is proxied with the wellness audience and the session's person", async () => {
      const person = await signIn(server, "state@example.com", LISTED);
      consented.add(LISTED);
      wellness.answer = () => ({ status: 200, body: { deviceHighWater: 7 } });
      const res = await state(server, person);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ deviceHighWater: 7 });
      expect(wellness.requests).toHaveLength(1);
      const sent = wellness.requests[0];
      expect(sent?.method).toBe("GET");
      expect(sent?.path).toBe("/internal/v1/mi-sueno/state");
      expect(sent?.query).toBe(`deviceId=${DEVICE}`);
      expect(sent?.headers["authorization"]).toBe(`Bearer oidc-for:${AUDIENCE}`);
      expect(sent?.headers[ACTOR_ID_HEADER]).toBe(LISTED);
    });

    it("sync is proxied as validated, and a client-sent actor header is never trusted", async () => {
      const person = await signIn(server, "sync@example.com", LISTED);
      consented.add(LISTED);
      wellness.answer = () => ({ status: 200, body: SYNC_ANSWER });
      const res = await sync(server, person, {
        [ACTOR_ID_HEADER]: LISTED_TOO,
        authorization: "Bearer client-supplied",
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(SYNC_ANSWER);
      const sent = wellness.requests[0];
      expect(sent?.method).toBe("POST");
      expect(sent?.path).toBe("/internal/v1/mi-sueno/sync");
      expect(sent?.headers[ACTOR_ID_HEADER]).toBe(LISTED);
      expect(sent?.headers["authorization"]).toBe(`Bearer oidc-for:${AUDIENCE}`);
      expect(JSON.parse(sent?.body ?? "{}")).toEqual(SYNC_BODY);
    });

    it("a client-sent actor header cannot open Mi Sueño for an account that is not listed", async () => {
      const person = await signIn(server, "spoofer@example.com", NOT_LISTED);
      consented.add(NOT_LISTED);
      const res = await state(server, person, { [ACTOR_ID_HEADER]: LISTED });
      expect(res.statusCode).toBe(404);
      expect(wellness.requests).toHaveLength(0);
    });

    it("sync needs the CSRF token, like every state-changing route", async () => {
      const person = await signIn(server, "csrf@example.com", LISTED);
      consented.add(LISTED);
      const res = await server.inject({
        method: "POST",
        url: "/v1/mi-sueno/sync",
        headers: { "content-type": "application/json", cookie: person.cookie },
        payload: JSON.stringify(SYNC_BODY),
      });
      expect(res.statusCode).toBe(403);
      expect(wellness.requests).toHaveLength(0);
    });

    it("a body the contracts schema refuses is a 400 and is never proxied", async () => {
      const person = await signIn(server, "invalid@example.com", LISTED);
      consented.add(LISTED);
      const res = await sync(server, person, {}, { ...SYNC_BODY, deviceSecret: "short" });
      expect(res.statusCode).toBe(400);
      expect(wellness.requests).toHaveLength(0);
    });

    describe("what the wellness service answers becomes", () => {
      let person: Signed;
      beforeEach(async () => {
        person = await signIn(server, "errors@example.com", LISTED);
        consented.add(LISTED);
      });
      const error = (status: number) => ({
        status,
        body: {
          error: {
            code: "INTERNAL",
            message: WELLNESS_INTERNALS,
            correlationId: "w",
            details: { leak: WELLNESS_INTERNALS },
          },
        },
      });

      it.each([
        ["401 (the edge's fault, never the person's session)", 401],
        ["500", 500],
        ["503", 503],
      ])("%s: 502 UPSTREAM_UNAVAILABLE with nothing of wellness in it", async (_name, status) => {
        wellness.answer = () => error(status);
        for (const res of [await state(server, person), await sync(server, person)]) {
          expect(res.statusCode).toBe(502);
          const body = res.json() as { error: { code: string; details: unknown } };
          expect(body.error.code).toBe("UPSTREAM_UNAVAILABLE");
          expect(body.error.details).toEqual({});
          expect(res.body).not.toContain(WELLNESS_INTERNALS);
        }
      });

      it("a timeout: 502 UPSTREAM_UNAVAILABLE", async () => {
        wellness.answer = () => ({ status: 200, body: { deviceHighWater: 1 }, delayMs: 2_000 });
        const res = await state(server, person);
        expect(res.statusCode).toBe(502);
        expect((res.json() as { error: { code: string } }).error.code).toBe("UPSTREAM_UNAVAILABLE");
      });

      it("an answer outside the contract: 502", async () => {
        wellness.answer = () => ({
          status: 200,
          body: { deviceHighWater: -1, extra: WELLNESS_INTERNALS },
        });
        const res = await state(server, person);
        expect(res.statusCode).toBe(502);
        expect(res.body).not.toContain(WELLNESS_INTERNALS);
      });

      it("404: the 404 of a route that does not exist", async () => {
        wellness.answer = () => ({ ...error(404) });
        const res = await state(server, person);
        // Answered from inside the handler, so after the correlation id is
        // assigned: the body names it, where an unknown route says "unknown".
        // Status, headers, code, message and details are the same.
        const ours = visible(res);
        const unknown = visible(await unknownRoute(server, "GET", person));
        expect(ours.body.error["correlationId"]).not.toBe("unknown");
        ours.body.error["correlationId"] = "unknown";
        expect(ours).toEqual(unknown);
      });

      it("400: VALIDATION_FAILED as contracted, without the wellness details", async () => {
        wellness.answer = () => error(400);
        const res = await sync(server, person);
        expect(res.statusCode).toBe(400);
        const body = res.json() as { error: { code: string; details: unknown } };
        expect(body.error.code).toBe("VALIDATION_FAILED");
        expect(body.error.details).toEqual({});
        expect(res.body).not.toContain(WELLNESS_INTERNALS);
      });
    });

    it("logs only the route, the status, the latency and the request id: no person, device or body", async () => {
      const person = await signIn(server, "logs@example.com", LISTED);
      consented.add(LISTED);
      wellness.answer = (req) =>
        req.path.endsWith("/sync")
          ? { status: 200, body: SYNC_ANSWER }
          : { status: 200, body: { deviceHighWater: 1 } };
      booted.logs.length = 0;
      expect((await state(server, person)).statusCode).toBe(200);
      expect((await sync(server, person)).statusCode).toBe(200);

      const lines = booted.logs.map((line) => JSON.parse(line) as Record<string, unknown>);
      const requestLines = lines.filter((line) => line["message"] === "mi-sueno request");
      expect(requestLines).toHaveLength(2);
      for (const line of requestLines) {
        expect(Object.keys(line["data"] as object).sort()).toEqual([
          "latencyMs",
          "route",
          "status",
        ]);
        expect(typeof line["correlationId"]).toBe("string");
      }
      expect(requestLines.map((line) => (line["data"] as { route: string }).route)).toEqual([
        "mi-sueno.state",
        "mi-sueno.sync",
      ]);
      for (const raw of booted.logs) {
        for (const value of [LISTED, DEVICE, KEY, SECRET, PAYLOAD_MARKER, "diary.entry"]) {
          expect(raw).not.toContain(value);
        }
      }
    });
  });
});
