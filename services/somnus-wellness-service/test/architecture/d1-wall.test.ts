import { readFileSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cruise } from "dependency-cruiser";
import { afterEach, describe, expect, it } from "vitest";

/**
 * ADR 0034 tests 5 and 6, on the real import graph (dependency-cruiser), with
 * the rules read from `.dependency-cruiser.cjs` so there is one copy of them.
 *
 * - No client for another service, no code of another service.
 * - No Pub/Sub, Cloud Tasks or Scheduler publisher.
 * - No language-model client.
 *
 * Each rule has a meta-test that writes a forbidden import into src/ and
 * proves the rule fires, so a rule that silently matches nothing fails here.
 */

const SERVICE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const require = createRequire(import.meta.url);
const config = require(join(SERVICE_ROOT, ".dependency-cruiser.cjs")) as {
  forbidden: Array<{ name: string }>;
};

type Violation = { from: string; to: string; rule: { name: string } };

async function cruiseSrc(): Promise<Violation[]> {
  const result = await cruise([join(SERVICE_ROOT, "src")], {
    outputType: "json",
    // Without validate, the graph is built and no rule ever runs.
    validate: true,
    ruleSet: { forbidden: config.forbidden } as never,
    tsPreCompilationDeps: true,
    // Stop at the boundary: a fixture that reaches into another service must not
    // pull that whole service into the graph.
    doNotFollow: { path: ["node_modules", "^\\.\\./"] },
  });
  const parsed = JSON.parse(result.output as string) as { summary: { violations: Violation[] } };
  return parsed.summary.violations;
}

const CRUISE_TIMEOUT_MS = 60_000;

describe("the D1 wall (ADR 0034 §5, tests 5 and 6)", () => {
  it("declares the four rules", () => {
    expect(config.forbidden.map((rule) => rule.name).sort()).toEqual([
      "no-ai-client",
      "no-event-publisher",
      "no-other-service-code",
      "no-service-client",
    ]);
  });

  it(
    "src/ imports no service client, no publisher, no other service and no AI client",
    async () => {
      expect(await cruiseSrc()).toEqual([]);
    },
    CRUISE_TIMEOUT_MS,
  );

  it("package.json declares none of the forbidden packages", () => {
    const manifest = JSON.parse(readFileSync(join(SERVICE_ROOT, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const declared = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
    ];
    const forbidden =
      /^(@somnus\/cloud-run-client|google-auth-library|@google-cloud\/(pubsub|tasks|scheduler|vertexai|aiplatform)|openai|@anthropic-ai\/|@google\/(genai|generative-ai)|@mistralai\/|cohere-ai|langchain|@langchain\/|ollama|ai|@ai-sdk\/|groq-sdk|replicate|@huggingface\/)/;
    expect(declared.filter((name) => forbidden.test(name))).toEqual([]);
  });
});

describe("meta-test: each rule fires on a forbidden import", () => {
  const fixture = join(SERVICE_ROOT, "src", "__d1_wall_fixture.ts");

  afterEach(async () => {
    await rm(fixture, { force: true });
  });

  it.each([
    ["no-service-client", "@somnus/cloud-run-client"],
    ["no-service-client", "google-auth-library"],
    ["no-other-service-code", "../../somnus-edge-api/src/app.module.js"],
    ["no-event-publisher", "@google-cloud/pubsub"],
    ["no-event-publisher", "@google-cloud/tasks"],
    ["no-ai-client", "openai"],
    ["no-ai-client", "@anthropic-ai/sdk"],
    ["no-ai-client", "@google/genai"],
  ])(
    "%s flags an import of %s",
    async (rule, specifier) => {
      await writeFile(
        fixture,
        `import * as forbidden from "${specifier}";\nexport const x = forbidden;\n`,
      );
      const violations = await cruiseSrc();
      expect(violations).toContainEqual(
        expect.objectContaining({ rule: expect.objectContaining({ name: rule }) }),
      );
    },
    CRUISE_TIMEOUT_MS,
  );
});
