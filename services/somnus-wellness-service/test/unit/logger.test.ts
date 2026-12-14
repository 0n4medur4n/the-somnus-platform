import { describe, expect, it } from "vitest";
import { loadWellnessConfig } from "../../src/config/wellness.config.js";
import { SomnusLogger } from "../../src/infrastructure/logger/somnus.logger.js";
import { createWellnessLogger } from "../../src/infrastructure/logger/wellness-logger.js";

function capture(): { lines: Array<Record<string, unknown>>; write: (line: string) => void } {
  const lines: Array<Record<string, unknown>> = [];
  return { lines, write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>) };
}

describe("structured logs with redaction", () => {
  it("writes one JSON object per line, naming the service", () => {
    const { lines, write } = capture();
    createWellnessLogger(loadWellnessConfig({ SERVICE_COMMIT: "abc123" }), write).info("hello", {
      route: "/health/live",
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: "info",
      message: "hello",
      service: { name: "somnus-wellness-service", commit: "abc123" },
      data: { route: "/health/live" },
    });
  });

  it("redacts secrets, connection strings and anything that could carry Mi Sueño content", () => {
    const { lines, write } = capture();
    const sensitive = {
      password: "p",
      token: "t",
      authorization: "Bearer x",
      cookie: "c",
      databaseUrl: "mysql://u:p@h/somnus_wellness",
      WELLNESS_DATABASE_URL: "mysql://u:p@h/somnus_wellness",
      dsn: "mysql://u:p@h/somnus_wellness",
      payload: { minutes: 30 },
      body: "{}",
      note: "private",
      diaryEntry: "private",
      deviceSecret: "s",
      healthData: "h",
    };
    createWellnessLogger(loadWellnessConfig({}), write).warn("with secrets", sensitive);
    const data = lines[0]?.["data"] as Record<string, unknown>;
    for (const key of Object.keys(sensitive)) expect(data[key], key).toBe("[REDACTED]");
    expect(JSON.stringify(lines[0])).not.toContain("mysql://");
  });

  it("drops lines below the configured level", () => {
    const { lines, write } = capture();
    const logger = createWellnessLogger(loadWellnessConfig({ LOG_LEVEL: "warn" }), write);
    logger.info("hidden");
    logger.warn("shown");
    expect(lines.map((line) => line["message"])).toEqual(["shown"]);
  });
});

describe("the Nest logger adapter", () => {
  it("routes every Nest level through the redacting logger, never a raw trace", () => {
    const { lines, write } = capture();
    SomnusLogger.replaceGlobalLogger(
      createWellnessLogger(loadWellnessConfig({ LOG_LEVEL: "debug" }), write),
    );
    const adapter = new SomnusLogger();
    adapter.log("log", "Ctx");
    // Nest passes context as a string, but the adapter also accepts an object.
    adapter.warn("warn", { token: "secret-value" } as unknown as string);
    adapter.debug("debug");
    adapter.verbose("verbose", "");
    adapter.error("error", "Error: boom\n    at secret (file.ts:1:1)", "Ctx");
    expect(lines.map((line) => line["level"])).toEqual(["info", "warn", "debug", "debug", "error"]);
    expect(lines[0]?.["data"]).toEqual({ component: "Ctx" });
    expect(JSON.stringify(lines)).not.toContain("secret-value");
    expect(JSON.stringify(lines)).not.toContain("at secret");
    expect(lines[4]?.["data"]).toEqual({ component: "Ctx", hasTrace: true });
  });
});
