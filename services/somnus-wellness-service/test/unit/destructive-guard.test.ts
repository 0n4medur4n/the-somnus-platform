import { describe, expect, it } from "vitest";
import {
  assertWellnessDestructiveTarget,
  WELLNESS_DESTRUCTIVE_OPT_IN_ENV,
  WellnessDestructiveGuardError,
} from "../destructive-guard.js";

const dsn = (host: string, database = "somnus_wellness") =>
  `mysql://tester:not-a-real-password@${host}:3306/${database}`;
const armed = { [WELLNESS_DESTRUCTIVE_OPT_IN_ENV]: "1" } as NodeJS.ProcessEnv;

describe("the wellness destructive guard (ADR 0034 test 8)", () => {
  it.each(["127.0.0.1", "localhost", "[::1]"])("accepts somnus_wellness on %s", (host) => {
    expect(() => assertWellnessDestructiveTarget(dsn(host), armed)).not.toThrow();
  });

  it.each([
    ["unset", {}],
    ["0", { [WELLNESS_DESTRUCTIVE_OPT_IN_ENV]: "0" }],
    ["true", { [WELLNESS_DESTRUCTIVE_OPT_IN_ENV]: "true" }],
    ["identity's opt-in instead", { SOMNUS_ALLOW_DESTRUCTIVE_TESTS: "1" }],
  ])("refuses without the opt-in (%s)", (_label, env) => {
    expect(() =>
      assertWellnessDestructiveTarget(dsn("127.0.0.1"), env as NodeJS.ProcessEnv),
    ).toThrow(WellnessDestructiveGuardError);
  });

  it.each(["somnus_identity", "somnus_consent", "somnus_morpheo", "mysql", "somnus_wellness_x"])(
    "refuses database %s, even on loopback",
    (database) => {
      expect(() => assertWellnessDestructiveTarget(dsn("127.0.0.1", database), armed)).toThrow(
        WellnessDestructiveGuardError,
      );
    },
  );

  it.each(["remote-db.example.com", "10.0.0.5", "gateway01.eu-central-1.prod.aws.tidbcloud.com"])(
    "refuses a non-loopback host (%s): there is no allowlist",
    (host) => {
      expect(() =>
        assertWellnessDestructiveTarget(dsn(host), {
          ...armed,
          SOMNUS_DESTRUCTIVE_TEST_HOSTS: host,
        }),
      ).toThrow(WellnessDestructiveGuardError);
    },
  );

  it.each(["", "not-a-url", "mysql://"])("refuses an unparseable DSN (%s)", (value) => {
    expect(() => assertWellnessDestructiveTarget(value, armed)).toThrow(
      WellnessDestructiveGuardError,
    );
  });

  it("never puts the userinfo in the refusal", () => {
    let message = "";
    try {
      assertWellnessDestructiveTarget(
        "mysql://admin:s3cr3t-value@prod.example.com/somnus_wellness",
        armed,
      );
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("prod.example.com");
    expect(message).not.toContain("s3cr3t-value");
    expect(message).not.toContain("admin");
  });
});
