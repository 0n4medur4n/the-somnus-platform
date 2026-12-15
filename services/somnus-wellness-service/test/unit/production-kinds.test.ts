import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { DB_HEALTH } from "../../src/infrastructure/db/wellness-db.module.js";
import {
  PRODUCTION_WRITE_KINDS,
  type WellnessWriteKinds,
  WRITE_KINDS,
} from "../../src/modules/mi-sueno/write-kinds.js";

/**
 * Owner decision C6: no write kind in production code in B2. Tests register a
 * test-only kind (test/integration/support/harness.ts); this proves it cannot
 * reach the production build:
 *
 * 1. the app, wired as production wires it, knows no kind at all;
 * 2. no file under src/ imports anything from test/;
 * 3. the build compiles src/ only (tsconfig.build.json excludes test/).
 */
const SERVICE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith(".ts") ? [path] : [];
  });
}

describe("no write kind in the production build (C6)", () => {
  it("PRODUCTION_WRITE_KINDS is empty", () => {
    expect(PRODUCTION_WRITE_KINDS).toEqual([]);
  });

  it("the production-wired app knows no kind", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DB_HEALTH)
      .useValue({ ping: async () => undefined })
      .compile();
    expect(moduleRef.get<WellnessWriteKinds>(WRITE_KINDS).kinds()).toEqual([]);
    await moduleRef.close();
  });

  it("no file under src/ imports from test/", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(join(SERVICE_ROOT, "src"))) {
      for (const match of readFileSync(file, "utf8").matchAll(/from\s+["']([^"']+)["']/g)) {
        const target = join(dirname(file), match[1] ?? "");
        const rel = relative(SERVICE_ROOT, target).replace(/\\/g, "/");
        if (rel.startsWith("test/")) offenders.push(relative(SERVICE_ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("the build compiles src/ only", () => {
    const build = JSON.parse(readFileSync(join(SERVICE_ROOT, "tsconfig.build.json"), "utf8")) as {
      exclude?: string[];
    };
    const base = JSON.parse(readFileSync(join(SERVICE_ROOT, "tsconfig.json"), "utf8")) as {
      include?: string[];
    };
    expect(base.include).toEqual(["src/**/*.ts"]);
    expect(build.exclude).toContain("test");
  });
});
