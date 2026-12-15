import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * ADR 0036 test 5, service side: there is one write path. Only
 * src/modules/mi-sueno/sync.service.ts assigns a receive position, records a
 * processed key, registers a device, moves a high-water mark or runs a write
 * kind's handler; only the erase calls eraseAll; and only repositories call
 * Drizzle's insert, update or delete. The route half (exactly one route takes
 * items) is in test/contract/openapi.contract.test.ts.
 */

const SERVICE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SRC = join(SERVICE_ROOT, "src");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : path.endsWith(".ts") ? [path] : [];
  });
}

const files = walk(SRC).map((path) => ({
  at: relative(SERVICE_ROOT, path).replace(/\\/g, "/"),
  text: readFileSync(path, "utf8"),
}));

export function callers(
  sources: ReadonlyArray<{ at: string; text: string }>,
  pattern: RegExp,
): string[] {
  return sources.filter(({ text }) => pattern.test(text)).map(({ at }) => at);
}

const WRITE_CALLS =
  /\.(nextPosition|record|register|setHighWater|dropThrough)\(\s*scope\b|\.apply\(\s*tx\b/;
const ERASE_CALL = /\.eraseAll\(/;
/** Drizzle writes go through the database handle or a transaction; a hash's update() is not one. */
const DRIZZLE_WRITE = /\b(db|tx)\s*\.\s*(insert|update|delete)\(/;

describe("one write path (ADR 0036 §2, test 5)", () => {
  it("only sync.service.ts assigns positions, records keys, registers devices or applies a kind", () => {
    expect(callers(files, WRITE_CALLS)).toEqual(["src/modules/mi-sueno/sync.service.ts"]);
  });

  it("only the account service erases", () => {
    expect(callers(files, ERASE_CALL)).toEqual(["src/modules/mi-sueno/account.service.ts"]);
  });

  it("only repositories write to the database", () => {
    const writers = callers(files, DRIZZLE_WRITE).filter(
      (at) => !at.startsWith("src/infrastructure/db/repositories/"),
    );
    expect(writers).toEqual([]);
  });

  it("meta: a second caller is caught", () => {
    const fixture = [
      { at: "src/modules/mi-sueno/sync.service.ts", text: "await sequences.nextPosition(scope)" },
      { at: "src/modules/other/shortcut.ts", text: "await keys.record(scope, r)" },
      { at: "src/modules/other/direct.ts", text: "await this.db.insert(devices).values(row)" },
      { at: "src/domain/hash.ts", text: "createHash('sha256').update(secret)" },
      { at: "src/main.ts", text: "await app.register(plugin)" },
    ];
    expect(callers(fixture, WRITE_CALLS)).toEqual([
      "src/modules/mi-sueno/sync.service.ts",
      "src/modules/other/shortcut.ts",
    ]);
    expect(callers(fixture, DRIZZLE_WRITE)).toEqual(["src/modules/other/direct.ts"]);
  });
});
