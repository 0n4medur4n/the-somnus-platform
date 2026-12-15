import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { downStatements, WELLNESS_MIGRATIONS_DIR } from "../../src/infrastructure/db/migrate.js";

describe("the migration history", () => {
  it("lives in drizzle/ at the service root", () => {
    expect(existsSync(join(WELLNESS_MIGRATIONS_DIR, "meta", "_journal.json"))).toBe(true);
  });

  it("has a hand-written .down.sql for every migration", () => {
    const files = readdirSync(WELLNESS_MIGRATIONS_DIR);
    const ups = files.filter((f) => f.endsWith(".sql") && !f.endsWith(".down.sql"));
    expect(ups).toEqual(["0000_init.sql", "0001_sync_core.sql"]);
    for (const up of ups) expect(files).toContain(up.replace(/\.sql$/, ".down.sql"));
  });

  it("splits a down file into statements and ignores comment lines", () => {
    expect(
      downStatements("-- a comment\nDROP TABLE `a`;\n\n  -- another\nDROP TABLE `b`;\n"),
    ).toEqual(["DROP TABLE `a`", "DROP TABLE `b`"]);
    expect(downStatements("-- only comments\n-- here\n")).toEqual([]);
  });
});
