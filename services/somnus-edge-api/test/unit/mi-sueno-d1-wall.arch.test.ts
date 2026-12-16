import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * ADR 0034 §5 (test 5), the D1 wall inside the edge: the Mi Sueño module and
 * the Morpheo side of the edge do not import each other. Mi Sueño data and
 * Morpheo data meet nowhere in the edge, so no code path can carry one into the
 * other. Read from source, like no-tidb.arch.test.ts: no app boot.
 *
 * "The Morpheo side" is every module that calls the Morpheo service or holds
 * its client: morpheo, funnel, reports and the admin Morpheo case views.
 */

// Forward slashes on every platform, so the paths below read the same on Windows.
const srcRoot = fileURLToPath(new URL("../../src/", import.meta.url)).replaceAll("\\", "/");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = `${dir}${dir.endsWith("/") ? "" : "/"}${entry}`;
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (full.endsWith(".ts")) out.push(full);
  }
  return out;
}

/** Every module specifier a file imports or re-exports, static or dynamic. */
function specifiers(source: string): string[] {
  const found: string[] = [];
  for (const m of source.matchAll(/(?:import|export)\s[^"'`;]*?from\s*["']([^"']+)["']/g)) {
    found.push(m[1] ?? "");
  }
  for (const m of source.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) found.push(m[1] ?? "");
  for (const m of source.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) found.push(m[1] ?? "");
  return found;
}

const files = walk(srcRoot).map((full) => ({
  file: full.slice(srcRoot.length),
  source: readFileSync(full, "utf8"),
}));
const miSueno = files.filter((f) => f.file.startsWith("modules/mi-sueno/"));
const rest = files.filter((f) => !f.file.startsWith("modules/mi-sueno/"));

const MORPHEO_SIDE = /morpheo|\/funnel\/|\/reports\/|\/admin\//i;

describe("D1 wall in the edge (ADR 0034 §5)", () => {
  it("found the Mi Sueño module", () => {
    expect(miSueno.map((f) => f.file)).toContain("modules/mi-sueno/mi-sueno.module.ts");
  });

  it("Mi Sueño imports nothing from the Morpheo side", () => {
    const offenders = miSueno.flatMap((f) =>
      specifiers(f.source)
        .filter((s) => MORPHEO_SIDE.test(s))
        .map((s) => `${f.file} -> ${s}`),
    );
    expect(offenders).toEqual([]);
  });

  it("Mi Sueño never names the Morpheo client", () => {
    const offenders = miSueno.filter((f) => /MORPHEO_CLIENT|MorpheoModule/.test(f.source));
    expect(offenders.map((f) => f.file)).toEqual([]);
  });

  it("nothing but the root module imports Mi Sueño, and the wellness client stays inside it", () => {
    const importers = rest
      .filter((f) => specifiers(f.source).some((s) => /mi-sueno/i.test(s)))
      .map((f) => f.file);
    expect(importers).toEqual(["app.module.ts"]);
    const wellnessUsers = rest.filter((f) => /WELLNESS_CLIENT/.test(f.source)).map((f) => f.file);
    expect(wellnessUsers).toEqual([]);
  });
});
