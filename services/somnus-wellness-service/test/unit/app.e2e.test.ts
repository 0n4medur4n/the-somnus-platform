import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { DB_HEALTH } from "../../src/infrastructure/db/wellness-db.module.js";

const MARKER = "dsn-password-marker";

describe("the wellness service shell (e2e, no database)", () => {
  let app: NestFastifyApplication;
  const previous = process.env["WELLNESS_DATABASE_URL"];

  beforeAll(async () => {
    // A DSN with a recognisable password is in the environment while the app
    // runs: no response may ever contain it.
    process.env["WELLNESS_DATABASE_URL"] = `mysql://u:${MARKER}@127.0.0.1:3306/somnus_wellness`;
    // No database here: readiness is answered by a stub that succeeds. The real
    // database check runs in the integration suite.
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DB_HEALTH)
      .useValue({ ping: async () => undefined })
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
    if (previous === undefined) delete process.env["WELLNESS_DATABASE_URL"];
    else process.env["WELLNESS_DATABASE_URL"] = previous;
  });

  it("GET /health/live answers ok and echoes a valid correlation id", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/health/live",
      headers: { "x-correlation-id": "abc-123" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
    expect(response.headers["x-correlation-id"]).toBe("abc-123");
  });

  it("GET /health/ready answers ready", async () => {
    const response = await app.inject({ method: "GET", url: "/health/ready" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ready" });
  });

  it("replaces a malformed correlation id", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/health/live",
      headers: { "x-correlation-id": "bad id with spaces" },
    });
    expect(response.headers["x-correlation-id"]).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(response.headers["x-correlation-id"]).not.toBe("bad id with spaces");
  });

  it("GET /version shows build info and nothing else", async () => {
    const response = await app.inject({ method: "GET", url: "/version" });
    expect(response.statusCode).toBe(200);
    const body = response.json() as Record<string, string>;
    expect(Object.keys(body).sort()).toEqual(["commit", "env", "node", "service", "version"]);
    expect(body["service"]).toBe("somnus-wellness-service");
    expect(body["node"]).toBe(process.versions.node);
    expect(response.body).not.toContain(MARKER);
    expect(response.body).not.toContain("mysql://");
  });

  it.each([
    ["GET", "/v1/mi-sueno/config"],
    ["POST", "/v1/mi-sueno/sync"],
    ["GET", "/does-not-exist"],
  ] as const)("%s %s is not a route: §16 NOT_FOUND", async (method, url) => {
    const response = await app.inject({ method, url });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
    expect(response.body).not.toContain(MARKER);
  });
});

describe("readiness depends on the database", () => {
  it("GET /health/ready answers 503 UPSTREAM_UNAVAILABLE when the database does not answer", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DB_HEALTH)
      .useValue({
        ping: async () => {
          throw new Error("connect ECONNREFUSED 10.1.2.3:4000 somnus_wellness");
        },
      })
      .compile();
    const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    try {
      const response = await app.inject({ method: "GET", url: "/health/ready" });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ error: { code: "UPSTREAM_UNAVAILABLE" } });
      expect(response.body).not.toContain("10.1.2.3");
      expect(response.body).not.toContain("somnus_wellness");
    } finally {
      await app.close();
    }
  });
});
