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
 * 2. the service exposes health and version only: no business route, no
 *    internal route, and nothing but GET (B2 PR 2 is the empty service).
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

  it("documents health and version, and nothing else", () => {
    expect(Object.keys(committed.paths).sort()).toEqual([
      "/health/live",
      "/health/ready",
      "/version",
    ]);
    for (const [path, operations] of Object.entries(committed.paths)) {
      expect(Object.keys(operations), path).toEqual(["get"]);
    }
  });

  it("has no Mi Sueño or internal route yet", () => {
    const paths = Object.keys(committed.paths);
    expect(paths.filter((p) => p.startsWith("/v1") || p.startsWith("/internal"))).toEqual([]);
  });
});
