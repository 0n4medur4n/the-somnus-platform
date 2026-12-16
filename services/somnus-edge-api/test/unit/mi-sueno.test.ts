import { ErrorCode, SomnusError } from "@somnus/errors";
import { createLogger, type Logger } from "@somnus/observability";
import { describe, expect, it } from "vitest";
import { loggableUrl } from "../../src/common/interceptors/correlation.interceptor.js";
import { toEdgeError } from "../../src/modules/mi-sueno/mi-sueno.service.js";
import {
  isCanonicalUserId,
  MI_SUENO_TEST_ACCOUNTS_ENV,
  readMiSuenoSettings,
  WELLNESS_AUDIENCE_ENV,
  WELLNESS_BASE_URL_ENV,
} from "../../src/modules/mi-sueno/mi-sueno.settings.js";

const LISTED = "019b2c4e-0000-7000-8000-00000000000a";
const OTHER = "019b2c4e-0000-7000-8000-00000000000b";
const URL_ = "https://wellness.example.test";
const AUDIENCE = "https://wellness.example.test";

function capture(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const logger = createLogger({
    service: { name: "somnus-edge-api", env: "test", version: "0", commit: "test" },
    correlationId: "test",
    level: "debug",
    write: (line) => lines.push(line),
  });
  return { logger, lines };
}

function read(env: Record<string, string | undefined>) {
  const { logger, lines } = capture();
  return { settings: readMiSuenoSettings(env, logger), lines };
}

const ON = {
  NODE_ENV: "production",
  [WELLNESS_BASE_URL_ENV]: URL_,
  [WELLNESS_AUDIENCE_ENV]: AUDIENCE,
  [MI_SUENO_TEST_ACCOUNTS_ENV]: `${LISTED}, ${OTHER}`,
};

describe("readMiSuenoSettings: fail closed, never stop the edge (ADR 0034 §8)", () => {
  it("is on with a URL, an audience and a list, and keeps exactly the listed ids", () => {
    const { settings, lines } = read(ON);
    expect(settings).toEqual({
      enabled: true,
      baseUrl: URL_,
      audience: AUDIENCE,
      listed: new Set([LISTED, OTHER]),
    });
    expect(lines).toEqual([]);
  });

  it.each([
    ["nothing set", {}],
    ["no list", { ...ON, [MI_SUENO_TEST_ACCOUNTS_ENV]: undefined }],
    ["an empty list", { ...ON, [MI_SUENO_TEST_ACCOUNTS_ENV]: "" }],
    ["a blank list", { ...ON, [MI_SUENO_TEST_ACCOUNTS_ENV]: "   " }],
    ["the list off", { ...ON, [MI_SUENO_TEST_ACCOUNTS_ENV]: "off" }],
    ["no URL", { ...ON, [WELLNESS_BASE_URL_ENV]: undefined }],
    ["an empty URL", { ...ON, [WELLNESS_BASE_URL_ENV]: " " }],
    ["no audience", { ...ON, [WELLNESS_AUDIENCE_ENV]: undefined }],
    ["an empty audience", { ...ON, [WELLNESS_AUDIENCE_ENV]: "  " }],
  ])("%s: off, and nothing logged", (_name, env) => {
    const { settings, lines } = read(env);
    expect(settings).toEqual({ enabled: false });
    expect(lines).toEqual([]);
  });

  it.each([
    ["an email", `${LISTED},person@example.com`],
    ["a duplicate", `${LISTED},${LISTED}`],
    ["a UUIDv4", "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b"],
    ["garbage", "not-an-id"],
  ])("a malformed list (%s): off, exactly one error line, no value in it", (_name, list) => {
    const { settings, lines } = read({ ...ON, [MI_SUENO_TEST_ACCOUNTS_ENV]: list });
    expect(settings).toEqual({ enabled: false });
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(line["level"]).toBe("error");
    expect(line["message"]).toBe(
      "MI_SUENO_TEST_ACCOUNTS is malformed; Mi Sueño is off for everyone",
    );
    expect(line["data"]).toBeUndefined();
    expect(lines[0]).not.toContain(LISTED);
    expect(lines[0]).not.toContain("person@example.com");
    expect(lines[0]).not.toContain("not-an-id");
  });

  it.each([
    ["not a URL", "wellness"],
    ["plain http in production", "http://wellness.example.test"],
    ["another scheme", "ftp://wellness.example.test"],
  ])("a URL that is %s: off, one error line without the value", (_name, url) => {
    const { settings, lines } = read({ ...ON, [WELLNESS_BASE_URL_ENV]: url });
    expect(settings).toEqual({ enabled: false });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("WELLNESS_BASE_URL is not a valid URL here");
    expect(lines[0]).not.toContain(url);
  });

  it("allows plain http only in development and test, where the wellness service runs locally", () => {
    for (const nodeEnv of ["development", "test"]) {
      const { settings } = read({
        ...ON,
        NODE_ENV: nodeEnv,
        [WELLNESS_BASE_URL_ENV]: "http://127.0.0.1:8085",
      });
      expect(settings.enabled).toBe(true);
    }
  });
});

describe("isCanonicalUserId", () => {
  it("accepts only a lowercase UUIDv7 and never folds case", () => {
    expect(isCanonicalUserId(LISTED)).toBe(true);
    expect(isCanonicalUserId(LISTED.toUpperCase())).toBe(false);
    expect(isCanonicalUserId("6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b")).toBe(false);
    expect(isCanonicalUserId("")).toBe(false);
  });
});

describe("toEdgeError: what the person sees of a wellness failure", () => {
  const upstream = (status: number) =>
    new SomnusError(ErrorCode.INTERNAL, "wellness said something", {
      correlationId: "c",
      details: { upstreamStatus: status, upstreamCode: "INTERNAL", url: "https://wellness/x" },
    });

  it.each([
    [400, ErrorCode.VALIDATION_FAILED],
    [404, ErrorCode.NOT_FOUND],
    [401, ErrorCode.UPSTREAM_UNAVAILABLE],
    [403, ErrorCode.UPSTREAM_UNAVAILABLE],
    [409, ErrorCode.UPSTREAM_UNAVAILABLE],
    [500, ErrorCode.UPSTREAM_UNAVAILABLE],
    [503, ErrorCode.UPSTREAM_UNAVAILABLE],
  ])("%i becomes %s, with no detail of wellness", (status, code) => {
    const mapped = toEdgeError(upstream(status), "corr");
    expect(mapped.code).toBe(code);
    expect(mapped.details).toEqual({});
    expect(mapped.correlationId).toBe("corr");
  });

  it("a timeout, a network failure or anything unknown is unavailable", () => {
    const timeout = new SomnusError(ErrorCode.UPSTREAM_UNAVAILABLE, "timeout", {
      correlationId: "c",
      details: { url: "https://wellness/x", timeoutMs: 300 },
    });
    expect(toEdgeError(timeout, "corr").code).toBe(ErrorCode.UPSTREAM_UNAVAILABLE);
    expect(toEdgeError(timeout, "corr").details).toEqual({});
    expect(toEdgeError(new TypeError("fetch failed"), "corr").code).toBe(
      ErrorCode.UPSTREAM_UNAVAILABLE,
    );
    expect(toEdgeError("boom", "corr").code).toBe(ErrorCode.UPSTREAM_UNAVAILABLE);
  });
});

describe("loggableUrl: the debug request line never carries a Mi Sueño query", () => {
  it("drops the query of a Mi Sueño route", () => {
    expect(loggableUrl("/v1/mi-sueno/state?deviceId=6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b")).toBe(
      "/v1/mi-sueno/state",
    );
    expect(loggableUrl("/v1/mi-sueno/sync")).toBe("/v1/mi-sueno/sync");
  });

  it("leaves every other URL exactly as before", () => {
    expect(loggableUrl("/v1/legal-documents/current?locale=es")).toBe(
      "/v1/legal-documents/current?locale=es",
    );
    expect(loggableUrl("/v1/mi-suenos?x=1")).toBe("/v1/mi-suenos?x=1");
  });
});
