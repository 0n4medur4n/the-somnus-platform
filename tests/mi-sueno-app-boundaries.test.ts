import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Architectural guard for Mi Sueño in the app (ADR 0034 §5, the D1 wall; B2
 * PR 9).
 *
 * 1. Mi Sueño never imports the assessment, the clinical engine's client or
 *    any AI client, and the assessment never imports Mi Sueño. Mi Sueño
 *    imports only its own files, the app's API transport, the contracts and
 *    `idb` (an allowlist, so a new import has to be decided here).
 * 2. Outside its folder, the app imports Mi Sueño only through
 *    `mi-sueno/entry`, and that entry imports nothing from the runtime: the
 *    vault and the sync engine cannot reach the production bundle.
 *
 * Test files are not scanned: they may reach anything they test.
 */

const REPO_ROOT = resolve(__dirname, "..");
const APP_SRC = resolve(REPO_ROOT, "apps/somnus-app/src");
const MI_SUENO = resolve(APP_SRC, "mi-sueno");
const ASSESSMENT = resolve(APP_SRC, "assessment");

const SPECIFIER_RES: readonly RegExp[] = [
  /\bfrom\s+["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /^\s*import\s+["']([^"']+)["']/gm,
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (
      /\.(ts|tsx)$/.test(entry) &&
      !/\.test\.(ts|tsx)$/.test(entry) &&
      !/\.d\.ts$/.test(entry)
    )
      out.push(full);
  }
  return out;
}

type Import = { file: string; specifier: string; target: string | undefined };

/** Every import of a file; `target` is the resolved path for relative ones. */
function importsOf(file: string): Import[] {
  const text = readFileSync(file, "utf8");
  const found: Import[] = [];
  for (const re of SPECIFIER_RES) {
    for (const match of text.matchAll(re)) {
      const specifier = match[1] ?? "";
      const target = specifier.startsWith(".")
        ? resolve(dirname(file), specifier).replace(/\.js$/, "")
        : undefined;
      found.push({ file: relative(REPO_ROOT, file).replace(/\\/g, "/"), specifier, target });
    }
  }
  return found;
}

function inside(target: string | undefined, dir: string): boolean {
  return (
    target !== undefined &&
    (target === dir || target.startsWith(`${dir}\\`) || target.startsWith(`${dir}/`))
  );
}

const AI_OR_CLINICAL = /openai|anthropic|gpt|llm|\bai\b|morpheo|assessment|funnel|kids/i;

describe("Mi Sueño in the app: boundaries", () => {
  const miSuenoFiles = sourceFiles(MI_SUENO).filter(
    (file) => !inside(file, join(MI_SUENO, "testing")),
  );
  const appFiles = sourceFiles(APP_SRC);

  it("scans real files", () => {
    expect(miSuenoFiles.length).toBeGreaterThan(5);
    expect(appFiles.length).toBeGreaterThan(50);
  });

  it("Mi Sueño imports only its own files, the API transport, the contracts and idb", () => {
    const apiTransport = resolve(APP_SRC, "lib/api");
    const offending = miSuenoFiles
      .flatMap(importsOf)
      .filter(({ specifier, target }) =>
        target === undefined
          ? !["idb", "@somnus/api-contracts"].includes(specifier)
          : !inside(target, MI_SUENO) && target !== apiTransport,
      );
    expect(offending).toEqual([]);
  });

  it("Mi Sueño imports nothing of the assessment, the clinical engine or an AI client", () => {
    const offending = miSuenoFiles
      .flatMap(importsOf)
      .filter(
        ({ specifier, target }) =>
          AI_OR_CLINICAL.test(specifier) ||
          inside(target, ASSESSMENT) ||
          inside(target, resolve(APP_SRC, "lib/edge")) ||
          target === resolve(APP_SRC, "lib/edge"),
      );
    expect(offending).toEqual([]);
  });

  it("the assessment imports nothing of Mi Sueño", () => {
    const offending = sourceFiles(ASSESSMENT)
      .flatMap(importsOf)
      .filter(({ specifier, target }) => inside(target, MI_SUENO) || /mi-sueno/i.test(specifier));
    expect(offending).toEqual([]);
  });

  it("outside its folder, the app imports Mi Sueño only through mi-sueno/entry", () => {
    const entry = join(MI_SUENO, "entry");
    const offending = appFiles
      .filter((file) => !inside(file, MI_SUENO))
      .flatMap(importsOf)
      .filter(({ target }) => inside(target, MI_SUENO) && target !== entry);
    expect(offending).toEqual([]);
  });

  it("the entry reaches nothing of the runtime, so the runtime is not in the production bundle", () => {
    const runtime = join(MI_SUENO, "runtime");
    const reachable = new Set<string>();
    const queue = [join(MI_SUENO, "entry.ts")];
    while (queue.length > 0) {
      const file = queue.pop() as string;
      if (reachable.has(file)) continue;
      reachable.add(file);
      for (const { specifier, target } of importsOf(file)) {
        expect(target, `${file} imports package ${specifier}`).toBeDefined();
        queue.push(`${target}.ts`);
      }
    }
    const names = [...reachable].map((file) => relative(MI_SUENO, file).replace(/\\/g, "/"));
    expect(names.sort()).toEqual(["entry.ts", "shared.ts"]);
    expect([...reachable].some((file) => inside(file, runtime))).toBe(false);
  });

  it("no production file imports the IndexedDB fake", () => {
    const offending = appFiles
      .flatMap(importsOf)
      .filter(
        ({ specifier, file }) =>
          specifier.startsWith("fake-indexeddb") && !file.includes("/mi-sueno/testing/"),
      );
    expect(offending).toEqual([]);
  });
});
