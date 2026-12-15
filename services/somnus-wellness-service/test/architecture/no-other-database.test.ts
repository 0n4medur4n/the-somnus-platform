import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * ADR 0034 test 3 (architecture half): the service's own code names no other
 * database, no other service's connection variable, no DSN to anything but
 * `somnus_wellness`, and no table of another service.
 *
 * The names it refuses are read from the repository, not typed here: every
 * database the local and CI MySQL create, and every table another service
 * declares (Drizzle `mysqlTable`, SQL `CREATE TABLE`, SQLAlchemy
 * `__tablename__`). A table added to another service tomorrow is covered
 * without touching this file.
 *
 * Tests are not scanned: they name other databases on purpose, to refuse them.
 */

const SERVICE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REPO_ROOT = join(SERVICE_ROOT, "..", "..");
const OWN_DATABASE = "somnus_wellness";
const OWN_DSN_VARIABLE = "WELLNESS_DATABASE_URL";

const SKIP_DIRS = new Set(["node_modules", "dist", "coverage", ".venv", "__pycache__", ".git"]);

function walk(dir: string, accept: (file: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...walk(path, accept));
    else if (accept(path)) out.push(path);
  }
  return out;
}

/** The wellness code that ships or migrates: what this test holds to the rule. */
function ownFiles(root: string): string[] {
  return [
    ...walk(join(root, "src"), (f) => f.endsWith(".ts")),
    ...walk(join(root, "scripts"), (f) => f.endsWith(".ts")),
    ...walk(join(root, "drizzle"), (f) => f.endsWith(".sql") || f.endsWith(".json")),
    ...["drizzle.config.ts", "Dockerfile", "package.json"]
      .map((f) => join(root, f))
      .filter((f) => existsSync(f)),
  ];
}

function otherDatabases(): string[] {
  const sources = [
    ...walk(join(REPO_ROOT, "scripts", "dev-mysql-init"), (f) => f.endsWith(".sql")),
    join(REPO_ROOT, ".github", "workflows", "ci.yml"),
  ];
  const names = new Set<string>();
  for (const file of sources) {
    for (const match of readFileSync(file, "utf8").matchAll(
      /CREATE DATABASE IF NOT EXISTS (\w+)/g,
    )) {
      if (match[1]) names.add(match[1]);
    }
  }
  names.delete(OWN_DATABASE);
  return [...names].sort();
}

const TABLE_PATTERNS: ReadonlyArray<RegExp> = [
  /mysqlTable\(\s*["'`]([a-z0-9_]+)["'`]/g,
  /CREATE TABLE (?:IF NOT EXISTS )?`([a-z0-9_]+)`/g,
  /__tablename__\s*=\s*["']([a-z0-9_]+)["']/g,
];

function tablesIn(files: string[]): Set<string> {
  const names = new Set<string>();
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const pattern of TABLE_PATTERNS) {
      for (const match of text.matchAll(pattern)) if (match[1]) names.add(match[1]);
    }
  }
  return names;
}

function otherServicesTables(): string[] {
  const servicesDir = join(REPO_ROOT, "services");
  const files = readdirSync(servicesDir)
    .filter((name) => name !== "somnus-wellness-service")
    .flatMap((name) =>
      walk(join(servicesDir, name), (f) => /\.(ts|py|sql)$/.test(f) && !/[\\/]tests?[\\/]/.test(f)),
    );
  const own = tablesIn(ownFiles(SERVICE_ROOT));
  // A table this service declares itself is its own, whatever another service calls one of its own.
  return [...tablesIn(files)].filter((name) => !own.has(name)).sort();
}

type Finding = { file: string; found: string };

function scan(root: string): Finding[] {
  const databases = otherDatabases();
  const tables = otherServicesTables();
  const findings: Finding[] = [];
  for (const file of ownFiles(root)) {
    const text = readFileSync(file, "utf8");
    const at = relative(root, file);
    for (const name of databases) {
      if (new RegExp(`\\b${name}\\b`).test(text)) findings.push({ file: at, found: name });
    }
    for (const match of text.matchAll(/\b([A-Z][A-Z0-9_]*_)?DATABASE_URL\b/g)) {
      if (match[0] !== OWN_DSN_VARIABLE) findings.push({ file: at, found: match[0] });
    }
    for (const match of text.matchAll(/mysql(?:\+\w+)?:\/\/[^\s"'`]+/g)) {
      const path = match[0].replace(/^[^/]*\/\/[^/]*\/?/, "").split(/[?#]/)[0] ?? "";
      const database = path.replace(/\$\{[^}]+\}/, OWN_DATABASE);
      if (database !== OWN_DATABASE)
        findings.push({ file: at, found: "a DSN to another database" });
    }
    for (const name of tables) {
      if (new RegExp(`["'\`]${name}["'\`]`).test(text)) findings.push({ file: at, found: name });
    }
  }
  return findings;
}

describe("own database only (ADR 0034 test 3)", () => {
  it("reads the other databases and tables from the repository", () => {
    // Guards against a scan that silently finds nothing to refuse.
    expect(otherDatabases()).toEqual(
      expect.arrayContaining(["somnus_identity", "somnus_consent", "somnus_morpheo"]),
    );
    expect(otherDatabases()).not.toContain(OWN_DATABASE);
    expect(otherServicesTables().length).toBeGreaterThan(20);
  });

  it("scans the service's own code", () => {
    const files = ownFiles(SERVICE_ROOT).map((f) => relative(SERVICE_ROOT, f).replace(/\\/g, "/"));
    expect(files).toEqual(
      expect.arrayContaining([
        "src/main.ts",
        "src/config/wellness.config.ts",
        "drizzle/0000_init.sql",
        "drizzle.config.ts",
        "package.json",
      ]),
    );
  });

  it("names no other database, connection variable, DSN or table", () => {
    expect(scan(SERVICE_ROOT)).toEqual([]);
  });
});
