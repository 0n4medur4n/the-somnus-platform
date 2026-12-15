import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { createOpenApiDocument } from "../../src/openapi.js";

/**
 * Contract test on the generated OpenAPI document (pattern of identity's): it
 * loads the committed schemas/openapi/wellness-service.json and proves that
 *
 * 1. it is exactly what the app generates now (no stale or hand-edited file);
 * 2. the route table is exactly health, version and the four internal Mi
 *    Sueño routes, with one write route and no public, admin or Nox route.
 */
const OPENAPI_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "schemas",
  "openapi",
  "wellness-service.json",
);

type Document = { openapi: string; paths: Record<string, Record<string, unknown>> };
const committed = JSON.parse(readFileSync(OPENAPI_PATH, "utf8")) as Document;

describe("schemas/openapi/wellness-service.json", () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("is what the app generates (run generate:openapi after a route change)", () => {
    expect(JSON.parse(JSON.stringify(createOpenApiDocument(app)))).toEqual(committed);
  });

  it("is OpenAPI 3", () => {
    expect(committed.openapi).toMatch(/^3\./);
  });

  it("documents exactly these routes", () => {
    const routes = Object.entries(committed.paths)
      .flatMap(([path, operations]) =>
        Object.keys(operations).map((m) => `${m.toUpperCase()} ${path}`),
      )
      .sort();
    expect(routes).toEqual([
      "GET /health/live",
      "GET /health/ready",
      "GET /internal/v1/mi-sueno/state",
      "GET /version",
      "POST /internal/v1/mi-sueno/devices/status",
      "POST /internal/v1/mi-sueno/erase",
      "POST /internal/v1/mi-sueno/sync",
    ]);
  });

  it("has exactly one write route, and no route names a kind (ADR 0036 §2, test 5)", () => {
    const takesItems = Object.entries(committed.paths).filter(([, operations]) =>
      JSON.stringify(operations).includes("SyncRequestDto"),
    );
    expect(takesItems.map(([path]) => path)).toEqual(["/internal/v1/mi-sueno/sync"]);
    for (const path of Object.keys(committed.paths)) {
      expect(path).not.toMatch(/diary|flag|habit|routine|note|reto|kind/i);
    }
  });

  it("has no public, admin or Nox route (ADR 0034 §2, ADR 0035 test 17)", () => {
    const paths = Object.keys(committed.paths);
    expect(paths.filter((p) => /admin|nox|^\/v1\//i.test(p))).toEqual([]);
  });
});
