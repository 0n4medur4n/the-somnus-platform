import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  WELLNESS_DESTRUCTIVE_DATABASE,
  WELLNESS_DESTRUCTIVE_OPT_IN_ENV,
  WELLNESS_LOOPBACK_HOSTS,
} from "../destructive-guard.js";

/**
 * ADR 0034 test 8: the wiring between ci.yml and this service's destructive
 * guard. The integration setup and `db:migrate:down` drop tables in whatever
 * database ci.yml hands them, and the two files know each other only by string,
 * so the names here are imported from the guard, never typed again.
 *
 * It proves, over the workflow source (no YAML parser in the repository, the
 * same approach as identity's wiring test, which is not changed):
 *
 *  1. exactly one job runs the destructive wellness commands: wellness-service;
 *  2. it sets the opt-in to the string "1";
 *  3. its DSN is loopback and names somnus_wellness;
 *  4. it declares no GitHub Environment, so it cannot inherit a real credential;
 *  5. no other job sets the wellness opt-in;
 *  6. no run: script of that job contains a ${{ }} expression (values go
 *     through env:).
 */

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const workflow = readFileSync(`${repoRoot}.github/workflows/ci.yml`, "utf8");

/** Full-line comments removed: a comment wires nothing. */
const executable = workflow
  .split("\n")
  .filter((line) => !/^\s*#/.test(line))
  .join("\n");

type Job = { name: string; body: string };

function readJobs(source: string): Job[] {
  const lines = source.split("\n");
  const jobsAt = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  const jobs: Job[] = [];
  for (let i = jobsAt + 1; i < lines.length; i++) {
    const match = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(lines[i] ?? "");
    if (!match) continue;
    let end = lines.length;
    for (let j = i + 1; j < lines.length; j++) {
      if (/^ {2}\S/.test(lines[j] ?? "")) {
        end = j;
        break;
      }
    }
    jobs.push({ name: match[1] ?? "", body: lines.slice(i, end).join("\n") });
  }
  return jobs;
}

const jobs = readJobs(executable);

/** Both spellings of pnpm's filter flag; the two commands that drop tables. */
const DESTRUCTIVE_COMMAND =
  /pnpm\s+(?:--filter|-F)\s+@somnus\/wellness-service\s+(?:test:integration|db:migrate:down)\b/;
const destructiveJobs = jobs.filter((job) => DESTRUCTIVE_COMMAND.test(job.body));
const job = destructiveJobs[0];

function envValue(body: string | undefined, key: string): string | null {
  const match = new RegExp(`^\\s+${key}:\\s*(.+)$`, "m").exec(body ?? "");
  return match?.[1]?.trim() ?? null;
}

function runScripts(body: string): string[] {
  const lines = body.split("\n");
  const scripts: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const inline = /^(\s+)(?:- )?run:\s+(?![|>])(.+)$/.exec(line);
    if (inline?.[2]) {
      scripts.push(inline[2]);
      continue;
    }
    const block = /^(\s+)(?:- )?run:\s+[|>]-?\s*$/.exec(line);
    if (!block?.[1]) continue;
    const indent = block[1].length;
    const buffer: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j] ?? "";
      if (next.trim() !== "" && (next.match(/^ */)?.[0].length ?? 0) <= indent) break;
      buffer.push(next);
    }
    scripts.push(buffer.join("\n"));
  }
  return scripts;
}

describe("ci.yml runs the destructive wellness commands in one job", () => {
  it("parsed the workflow's jobs", () => {
    expect(jobs.length).toBeGreaterThan(5);
    expect(jobs.map((j) => j.name)).toContain("wellness-service");
  });

  it("only wellness-service runs them", () => {
    expect(destructiveJobs.map((j) => j.name)).toEqual(["wellness-service"]);
  });
});

describe("the job hands the guard a disposable target", () => {
  it('sets the opt-in to the string "1"', () => {
    expect(envValue(job?.body, WELLNESS_DESTRUCTIVE_OPT_IN_ENV)).toBe('"1"');
  });

  it("points the DSN at loopback and at somnus_wellness", () => {
    const dsn = envValue(job?.body, "WELLNESS_DATABASE_URL");
    expect(dsn, "the job does not set WELLNESS_DATABASE_URL").not.toBeNull();
    const url = new URL(dsn ?? "");
    expect(
      WELLNESS_LOOPBACK_HOSTS,
      `the wellness job targets "${url.hostname}", which is not loopback. It drops tables there`,
    ).toContain(url.hostname.toLowerCase());
    expect(url.pathname.replace(/^\//, "")).toBe(WELLNESS_DESTRUCTIVE_DATABASE);
  });

  it("declares no GitHub Environment", () => {
    expect(job?.body).not.toMatch(/^\s+environment:\s*\S/m);
  });

  it("is the only job that sets the wellness opt-in", () => {
    const others = jobs
      .filter((j) => j.name !== "wellness-service")
      .filter((j) => j.body.includes(WELLNESS_DESTRUCTIVE_OPT_IN_ENV))
      .map((j) => j.name);
    expect(others).toEqual([]);
  });

  it("puts no actions expression inside a run: script", () => {
    const scripts = runScripts(job?.body ?? "");
    expect(scripts.length).toBeGreaterThan(3);
    for (const script of scripts) expect(script).not.toContain("${{");
  });
});
