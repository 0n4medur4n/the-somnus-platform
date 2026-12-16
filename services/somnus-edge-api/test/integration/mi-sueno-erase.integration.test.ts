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
import {
  IDENTITY_CLIENT,
  MORPHEO_CLIENT,
  REPORT_CLIENT,
  WORKER_CLIENT,
} from "../../src/infrastructure/internal-clients/internal-clients.module.js";
import {
  MI_SUENO_LOGGER,
  MI_SUENO_TEST_ACCOUNTS_ENV,
  WELLNESS_AUDIENCE_ENV,
  WELLNESS_BASE_URL_ENV,
} from "../../src/modules/mi-sueno/mi-sueno.settings.js";
import { clearAuthEmulator, clearFirestoreEmulator, signUpTestUser } from "../support/emulator.js";
import { makeFakeIdentityClient, type RecordedRequest } from "../support/fake-identity.js";
import { FakeWellness } from "../support/fake-wellness.js";

// As in mi-sueno.integration.test.ts: in `gcp` mode the OIDC token names its
// audience, so the fake wellness server shows which audience the edge used.
vi.mock("@somnus/cloud-run-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@somnus/cloud-run-client")>();
  return {
    ...actual,
    createGoogleTokenProvider: async (options: { audience: string }) => ({
      getIdToken: async () => `oidc-for:${options.audience}`,
    }),
  };
});

const LISTED = "019b2c4e-0000-7000-8000-00000000000a";
const NOT_LISTED = "019b2c4e-0000-7000-8000-00000000000c";
const AUDIENCE = "https://wellness.example.test";
const DEVICE = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const SECRET = "Q2xhdmUtZGUtcHJ1ZWJhLW5vLWVzLXVuLXNlY3JldG8";
const STATUS_BODY = { deviceId: DEVICE, deviceSecret: SECRET };
const WELLNESS_INTERNALS = "wellness-internal-detail-never-shown";

type Signed = { cookie: string; csrf: string };
type Booted = { app: NestFastifyApplication; server: FastifyInstance; logs: string[] };

const ENV_KEYS = [
  WELLNESS_BASE_URL_ENV,
  WELLNESS_AUDIENCE_ENV,
  MI_SUENO_TEST_ACCOUNTS_ENV,
  "INTERNAL_AUTH_MODE",
  "INTERNAL_TIMEOUT_MS",
] as const;

describe("Mi Sueño in account deletion and the anonymous device check (B2 PR 6)", () => {
  const wellness = new FakeWellness();
  let wellnessUrl = "";
  const savedEnv: Record<string, string | undefined> = {};

  /** Every downstream call of a deletion, in order, across all fakes. */
  const order: string[] = [];
  /** Firebase uid -> Somnus user id, as identity's resolve answers. */
  const users = new Map<string, string>();

  const identity = makeFakeIdentityClient((req) => {
    const body = req.body === undefined ? {} : (JSON.parse(req.body) as Record<string, string>);
    if (req.path === "/internal/v1/users/resolve") {
      const userId = users.get(body["providerUserId"] ?? "");
      return userId === undefined
        ? { status: 404, body: { error: { code: "NOT_FOUND", message: "x", correlationId: "x" } } }
        : {
            status: 200,
            body: { userId, email: "person@example.com", locale: "es", status: "active" },
          };
    }
    order.push(`identity ${req.method} ${req.path}`);
    if (req.method === "DELETE" && req.path === "/v1/me") return { status: 204 };
    return {
      status: 404,
      body: { error: { code: "NOT_FOUND", message: "x", correlationId: "x" } },
    };
  });
  const morpheo = makeFakeIdentityClient((req) => {
    order.push(`morpheo ${req.method} ${req.path}`);
    return req.method === "GET"
      ? { status: 200, body: { assessments: [] } }
      : { status: 200, body: { deleted: 0 } };
  });
  const report = makeFakeIdentityClient((req) => {
    order.push(`report ${req.method} ${req.path}`);
    return { status: 200, body: { deleted: 0 } };
  });
  const worker = makeFakeIdentityClient((req) => {
    order.push(`worker ${req.method} ${req.path}`);
    return req.path === "/internal/v1/drive/account/erase"
      ? { status: 200, body: { erased: false, removedShares: 0 } }
      : { status: 200, body: { deleted: 0 } };
  });
  const identityRequests: RecordedRequest[] = identity.requests;

  async function boot(env: Partial<Record<(typeof ENV_KEYS)[number], string>>): Promise<Booted> {
    for (const key of ENV_KEYS) delete process.env[key];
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
      .overrideProvider(MORPHEO_CLIENT)
      .useValue(morpheo.client)
      .overrideProvider(REPORT_CLIENT)
      .useValue(report.client)
      .overrideProvider(WORKER_CLIENT)
      .useValue(worker.client)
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

  const ON = (list = LISTED) => ({
    [WELLNESS_BASE_URL_ENV]: wellnessUrl,
    [WELLNESS_AUDIENCE_ENV]: AUDIENCE,
    [MI_SUENO_TEST_ACCOUNTS_ENV]: list,
    INTERNAL_AUTH_MODE: "gcp",
    INTERNAL_TIMEOUT_MS: "300",
  });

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

  function deleteAccount(
    server: FastifyInstance,
    who: Signed,
    headers: Record<string, string> = {},
  ) {
    return server.inject({
      method: "DELETE",
      url: "/v1/me",
      headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...headers },
    });
  }

  function deviceStatus(
    server: FastifyInstance,
    headers: Record<string, string> = {},
    body: unknown = STATUS_BODY,
  ) {
    return server.inject({
      method: "POST",
      url: "/v1/mi-sueno/device-status",
      headers: { "content-type": "application/json", ...headers },
      payload: JSON.stringify(body),
    });
  }

  /** The 404 of a route that does not exist (a signed-in POST, so CSRF passes). */
  function unknownRoute(server: FastifyInstance, who: Signed) {
    return server.inject({
      method: "POST",
      url: "/v1/no-such-route",
      headers: { "content-type": "application/json", cookie: who.cookie, "x-csrf-token": who.csrf },
      payload: JSON.stringify(STATUS_BODY),
    });
  }

  function visible(res: LightMyRequestResponse) {
    const headers = { ...res.headers };
    delete headers["date"];
    delete headers["x-correlation-id"];
    delete headers["content-length"];
    return { status: res.statusCode, headers, body: res.json() as unknown };
  }

  const TODAY = [
    "morpheo GET /internal/v1/assessments/mine",
    "morpheo POST /internal/v1/maintenance/user-assessments/delete",
    "worker POST /internal/v1/drive/account/erase",
    "worker POST /internal/v1/notifications/recipient/erase",
    "identity DELETE /v1/me",
  ];

  beforeAll(async () => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    wellnessUrl = await wellness.start();
  });

  afterAll(async () => {
    await wellness.stop();
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  beforeEach(async () => {
    await clearAuthEmulator();
    await clearFirestoreEmulator();
    users.clear();
    order.length = 0;
    wellness.requests.length = 0;
    identityRequests.length = 0;
    wellness.answer = (req) => {
      order.push(`wellness ${req.method} ${req.path}`);
      return { status: 200, body: { erased: true } };
    };
  });

  describe("account deletion", () => {
    it.each([
      ["none of the Mi Sueño variables set", () => ({})],
      ["Mi Sueño on, the account not listed", () => ON()],
      ["the list off", () => ON("off")],
      ["the list malformed", () => ON(`${NOT_LISTED},person@example.com`)],
    ])("%s: exactly the calls and order of today, 204, wellness never called", async (_n, env) => {
      const booted = await boot(env());
      try {
        const person = await signIn(booted.server, "unlisted@example.com", NOT_LISTED);
        const res = await deleteAccount(booted.server, person);
        expect(res.statusCode).toBe(204);
        expect(order).toEqual(TODAY);
        expect(wellness.requests).toHaveLength(0);
      } finally {
        await booted.app.close();
      }
    });

    describe("a listed account", () => {
      let booted: Booted;
      beforeAll(async () => {
        booted = await boot(ON());
      });
      afterAll(async () => {
        await booted.app.close();
      });

      it("erases Mi Sueño right before the identity account, as the session's person, with the wellness audience", async () => {
        const person = await signIn(booted.server, "listed@example.com", LISTED);
        const res = await deleteAccount(booted.server, person, {
          [ACTOR_ID_HEADER]: NOT_LISTED,
          authorization: "Bearer client-supplied",
        });
        expect(res.statusCode).toBe(204);
        expect(order).toEqual([
          ...TODAY.slice(0, 4),
          "wellness POST /internal/v1/mi-sueno/erase",
          ...TODAY.slice(4),
        ]);
        const sent = wellness.requests[0];
        expect(sent?.headers[ACTOR_ID_HEADER]).toBe(LISTED);
        expect(sent?.headers["authorization"]).toBe(`Bearer oidc-for:${AUDIENCE}`);
        expect(sent?.body).toBe("");
        // No consent is asked for an erase.
        expect(identityRequests.some((r) => r.path === "/internal/v1/consents/check")).toBe(false);
      });

      it.each([
        ["401", { status: 401 }],
        ["404", { status: 404 }],
        ["500", { status: 500 }],
        ["a timeout", { status: 200, body: { erased: true }, delayMs: 2_000 }],
      ])(
        "wellness %s: 502 UPSTREAM_UNAVAILABLE, and the identity account is not touched",
        async (_n, answer) => {
          const person = await signIn(booted.server, "fails@example.com", LISTED);
          wellness.answer = (req) => {
            order.push(`wellness ${req.method} ${req.path}`);
            return {
              ...answer,
              body: answer.body ?? {
                error: { code: "INTERNAL", message: WELLNESS_INTERNALS, correlationId: "w" },
              },
            };
          };
          const res = await deleteAccount(booted.server, person);
          expect(res.statusCode).toBe(502);
          const body = res.json() as { error: { code: string; details: unknown } };
          expect(body.error.code).toBe("UPSTREAM_UNAVAILABLE");
          expect(body.error.details).toEqual({});
          expect(res.body).not.toContain(WELLNESS_INTERNALS);
          expect(order).not.toContain("identity DELETE /v1/me");
          // The session still works, so the person can try again.
          const again = await booted.server.inject({
            method: "GET",
            url: "/v1/me",
            headers: { cookie: person.cookie },
          });
          expect(again.statusCode).not.toBe(401);
        },
      );

      it("logs no person, no email and no body", async () => {
        const person = await signIn(booted.server, "logs@example.com", LISTED);
        booted.logs.length = 0;
        expect((await deleteAccount(booted.server, person)).statusCode).toBe(204);
        for (const raw of booted.logs) {
          expect(raw).not.toContain(LISTED);
          expect(raw).not.toContain("logs@example.com");
        }
        const erase = booted.logs
          .map((l) => JSON.parse(l) as Record<string, unknown>)
          .filter((l) => (l["data"] as { route?: string } | undefined)?.route === "mi-sueno.erase");
        expect(erase).toHaveLength(1);
        expect(Object.keys(erase[0]?.["data"] as object).sort()).toEqual([
          "latencyMs",
          "route",
          "status",
        ]);
      });
    });
  });

  describe("POST /v1/mi-sueno/device-status", () => {
    it.each([
      ["none of the variables set", () => ({})],
      ["the list off", () => ON("off")],
      ["the list malformed", () => ON("not-an-id")],
      ["no audience", () => ({ ...ON(), [WELLNESS_AUDIENCE_ENV]: "" })],
    ])(
      "off (%s): the 404 of a route that does not exist, wellness never called",
      async (_n, env) => {
        const booted = await boot(env());
        try {
          const someone = await signIn(booted.server, "probe@example.com", NOT_LISTED);
          const res = await deviceStatus(booted.server);
          expect(res.statusCode).toBe(404);
          expect(visible(res)).toEqual(visible(await unknownRoute(booted.server, someone)));
          expect(wellness.requests).toHaveLength(0);
        } finally {
          await booted.app.close();
        }
      },
    );

    describe("on", () => {
      let booted: Booted;
      beforeAll(async () => {
        booted = await boot(ON());
      });
      afterAll(async () => {
        await booted.app.close();
      });

      it.each([["known"], ["unknown"]])(
        "anonymous, without CSRF: proxied as validated, and the answer %s comes back as is",
        async (status) => {
          wellness.answer = () => ({ status: 200, body: { status } });
          const res = await deviceStatus(booted.server);
          expect(res.statusCode).toBe(200);
          expect(res.json()).toEqual({ status });
          const sent = wellness.requests[0];
          expect(sent?.method).toBe("POST");
          expect(sent?.path).toBe("/internal/v1/mi-sueno/devices/status");
          expect(JSON.parse(sent?.body ?? "{}")).toEqual(STATUS_BODY);
          expect(sent?.headers["authorization"]).toBe(`Bearer oidc-for:${AUDIENCE}`);
          expect(sent?.headers[ACTOR_ID_HEADER]).toBeUndefined();
        },
      );

      it("names no person: neither a client actor header nor a session reaches wellness", async () => {
        const person = await signIn(booted.server, "signedin@example.com", LISTED);
        wellness.answer = () => ({ status: 200, body: { status: "known" } });
        const res = await deviceStatus(booted.server, {
          cookie: person.cookie,
          [ACTOR_ID_HEADER]: LISTED,
          authorization: "Bearer client-supplied",
        });
        expect(res.statusCode).toBe(200);
        const sent = wellness.requests[0];
        expect(sent?.headers[ACTOR_ID_HEADER]).toBeUndefined();
        expect(sent?.headers["authorization"]).toBe(`Bearer oidc-for:${AUDIENCE}`);
        expect(sent?.headers["cookie"]).toBeUndefined();
      });

      it("a body the contracts schema refuses is a 400 and is never proxied", async () => {
        const res = await deviceStatus(booted.server, {}, { deviceId: DEVICE });
        expect(res.statusCode).toBe(400);
        expect(wellness.requests).toHaveLength(0);
      });

      it.each([
        ["401", { status: 401 }],
        ["500", { status: 500 }],
        ["a timeout", { status: 200, body: { status: "known" }, delayMs: 2_000 }],
        ["an answer outside the contract", { status: 200, body: { status: "maybe" } }],
      ])("wellness %s: 502 UPSTREAM_UNAVAILABLE with nothing of wellness", async (_n, answer) => {
        wellness.answer = () => ({
          ...answer,
          body: answer.body ?? {
            error: { code: "INTERNAL", message: WELLNESS_INTERNALS, correlationId: "w" },
          },
        });
        const res = await deviceStatus(booted.server);
        expect(res.statusCode).toBe(502);
        expect((res.json() as { error: { code: string } }).error.code).toBe("UPSTREAM_UNAVAILABLE");
        expect(res.body).not.toContain(WELLNESS_INTERNALS);
      });

      it("logs no device id and no secret", async () => {
        wellness.answer = () => ({ status: 200, body: { status: "unknown" } });
        booted.logs.length = 0;
        await deviceStatus(booted.server);
        for (const raw of booted.logs) {
          expect(raw).not.toContain(DEVICE);
          expect(raw).not.toContain(SECRET);
        }
        const lines = booted.logs
          .map((l) => JSON.parse(l) as Record<string, unknown>)
          .filter((l) => l["message"] === "mi-sueno request");
        expect(lines).toHaveLength(1);
        expect(Object.keys(lines[0]?.["data"] as object).sort()).toEqual([
          "latencyMs",
          "route",
          "status",
        ]);
      });
    });

    it("is limited to 30 per 10 minutes per IP, and sends no rate-limit headers", async () => {
      const booted = await boot(ON());
      try {
        wellness.answer = () => ({ status: 200, body: { status: "known" } });
        for (let i = 0; i < 30; i++) {
          const res = await deviceStatus(booted.server);
          expect(res.statusCode).toBe(200);
          expect(res.headers["x-ratelimit-limit"]).toBeUndefined();
        }
        const over = await deviceStatus(booted.server);
        expect(over.statusCode).toBe(429);
        expect(over.headers["x-ratelimit-limit"]).toBeUndefined();
        expect(wellness.requests).toHaveLength(30);
      } finally {
        await booted.app.close();
      }
    });
  });
});
