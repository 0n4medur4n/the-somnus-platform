/**
 * Writes schemas/openapi/wellness-service.json (build plan §3.4: generated from
 * the routes and Zod DTOs, never hand-written). CI regenerates it and fails if
 * the committed file differs.
 *
 * Usage: pnpm --filter @somnus/wellness-service generate:openapi
 */
import "reflect-metadata";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter } from "@nestjs/platform-fastify";
import { AppModule } from "../src/app.module.js";
import { createOpenApiDocument } from "../src/openapi.js";

const OUT_PATH = resolve(process.cwd(), "..", "..", "schemas", "openapi", "wellness-service.json");

async function main(): Promise<void> {
  const app = await NestFactory.create(AppModule, new FastifyAdapter({ logger: false }), {
    logger: false,
  });
  await app.init();
  const document = createOpenApiDocument(app);
  await app.close();

  mkdirSync(dirname(OUT_PATH), { recursive: true });
  writeFileSync(OUT_PATH, `${JSON.stringify(document, null, 2)}\n`, "utf8");
  process.stdout.write("OpenAPI written to schemas/openapi/wellness-service.json\n");
}

main().catch((err: unknown) => {
  process.stderr.write(
    `OpenAPI generation failed: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
