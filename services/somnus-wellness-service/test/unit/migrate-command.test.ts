import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool } from "mysql2/promise";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  describeFailure,
  type MigrateCommandDeps,
  readMigrationTags,
  runWellnessMigrateCommand,
} from "../../src/infrastructure/db/migrate-command.js";

/**
 * The migration job's refusals and its output, without a database. Every
 * refusal must happen before a pool exists, and no line may carry the DSN or
 * any part of it.
 */

const SERVICE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const USER = "wellness-user-7c1e";
const SECRET = "pw-that-must-never-be-printed-91f2";
const HOST = "db-host-4b8a.example.internal";
const dsn = (database: string) => `mysql://${USER}:${SECRET}@${HOST}:4000/${database}`;

type Recorded = { deps: MigrateCommandDeps; lines: string[]; pools: number };

function recorder(pool?: Partial<Pool>): Recorded {
  const recorded: Recorded = { lines: [], pools: 0, deps: undefined as never };
  recorded.deps = {
    out: (line) => recorded.lines.push(line),
    err: (line) => recorded.lines.push(line),
    createPool: () => {
      recorded.pools += 1;
      return { end: async () => undefined, ...pool } as unknown as Pool;
    },
  };
  return recorded;
}

function expectNoSecret(lines: string[]): void {
  const all = lines.join("\n");
  for (const forbidden of [SECRET, USER, HOST, "mysql://", "@"]) {
    expect(all, `the output contains ${forbidden}`).not.toContain(forbidden);
  }
}

const deployed = (database: string) => ({
  NODE_ENV: "production",
  WELLNESS_DB_SSL: "true",
  WELLNESS_DATABASE_URL: dsn(database),
});

describe("the migration job refuses any database but somnus_wellness", () => {
  for (const database of [
    "somnus_identity",
    "somnus_wellness_old",
    "SOMNUS_WELLNESS",
    "somnus_wellness/x",
    "",
  ]) {
    it(`refuses "${database}" before opening a pool, and prints no part of the DSN`, async () => {
      const r = recorder();
      expect(await runWellnessMigrateCommand(deployed(database), r.deps)).toBe(1);
      expect(r.pools).toBe(0);
      expect(r.lines.join("\n")).toContain("must name the database somnus_wellness");
      expectNoSecret(r.lines);
    });
  }

  it("refuses when WELLNESS_DATABASE_URL is not set, even in development", async () => {
    for (const env of [{}, { NODE_ENV: "development", WELLNESS_DATABASE_URL: "" }]) {
      const r = recorder();
      expect(await runWellnessMigrateCommand(env, r.deps)).toBe(1);
      expect(r.pools).toBe(0);
      expect(r.lines).toEqual(["[migrate] refused: WELLNESS_DATABASE_URL is not set"]);
    }
  });

  it("refuses a deployed run without TLS", async () => {
    const r = recorder();
    const env = { ...deployed("somnus_wellness"), WELLNESS_DB_SSL: "false" };
    expect(await runWellnessMigrateCommand(env, r.deps)).toBe(1);
    expect(r.pools).toBe(0);
    expect(r.lines.join("\n")).toContain("WELLNESS_DB_SSL");
    expectNoSecret(r.lines);
  });
});

describe("a database failure prints the class and code, never the driver message", () => {
  it("an access-denied error that names the user prints only its code", async () => {
    const denied = Object.assign(
      new Error(`Access denied for user '${USER}'@'${HOST}' (using password: YES)`),
      { code: "ER_ACCESS_DENIED_ERROR" },
    );
    const r = recorder({ query: (async () => Promise.reject(denied)) as never });
    expect(await runWellnessMigrateCommand(deployed("somnus_wellness"), r.deps)).toBe(1);
    expect(r.pools).toBe(1);
    expect(r.lines).toEqual(["[migrate] failed: Error (ER_ACCESS_DENIED_ERROR)"]);
    expectNoSecret(r.lines);
  });

  it("describeFailure drops a code that is not a plain driver code", () => {
    expect(describeFailure(Object.assign(new TypeError("x"), { code: SECRET }))).toBe("TypeError");
    expect(describeFailure("a string")).toBe("string");
    expect(describeFailure(null)).toBe("object");
  });
});

describe("the journal", () => {
  it("lists the migrations in order", async () => {
    expect(await readMigrationTags()).toEqual(["0000_init", "0001_sync_core"]);
  });

  it("a missing journal is a failure with a non-zero exit, before any pool", async () => {
    await expect(readMigrationTags(join(SERVICE_ROOT, "no-such-dir"))).rejects.toThrow();
  });
});

describe("the job is up only and self-contained", () => {
  const source = (path: string) => readFileSync(join(SERVICE_ROOT, path), "utf-8");

  it("the entry and the command have no down path and import nothing from test/", () => {
    for (const path of ["src/migrate.ts", "src/infrastructure/db/migrate-command.ts"]) {
      const text = source(path);
      expect(text, path).not.toMatch(/MigrationsDown|\.down\.sql['"`]|from ["'][^"']*\/test\//);
    }
  });

  it("the image build deletes the down migrations before the runtime copies drizzle/", () => {
    const dockerfile = source("Dockerfile");
    const remove = dockerfile.indexOf("find drizzle -name '*.down.sql' -delete");
    const runtime = dockerfile.indexOf("FROM node:24-alpine AS runtime");
    const copy = dockerfile.indexOf(
      "COPY --from=build --chown=somnus:somnus /app/services/somnus-wellness-service/drizzle ./drizzle",
    );
    expect(remove).toBeGreaterThan(-1);
    expect(remove).toBeLessThan(runtime);
    expect(copy).toBeGreaterThan(runtime);
  });
});

describe("the entry point", () => {
  afterEach(() => {
    process.exitCode = undefined;
    vi.doUnmock("../../src/infrastructure/db/migrate-command.js");
    vi.resetModules();
  });

  it("hands process.env to the command and exits with its code", async () => {
    const run = vi.fn(async () => 3);
    vi.doMock("../../src/infrastructure/db/migrate-command.js", () => ({
      runWellnessMigrateCommand: run,
    }));
    await import("../../src/migrate.js");
    expect(run).toHaveBeenCalledWith(process.env);
    expect(process.exitCode).toBe(3);
  });
});
