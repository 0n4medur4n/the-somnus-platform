import { describe, expect, it } from "vitest";
import {
  loadWellnessConfig,
  WELLNESS_LOCAL_DSN,
  WellnessConfigError,
} from "../../src/config/wellness.config.js";

const SECRET = "pw-that-must-never-be-printed";
const DEPLOYED_DSN = `mysql://wellness:${SECRET}@db.example.internal:4000/somnus_wellness`;

function refusal(env: NodeJS.ProcessEnv): string {
  try {
    loadWellnessConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(WellnessConfigError);
    return (error as Error).message;
  }
  throw new Error("the configuration was accepted");
}

describe("configuration: valid", () => {
  it("defaults to the local loopback database in development", () => {
    const config = loadWellnessConfig({});
    expect(config.NODE_ENV).toBe("development");
    expect(config.WELLNESS_DATABASE_URL).toBe(WELLNESS_LOCAL_DSN);
    expect(config.WELLNESS_DB_SSL).toBe(false);
    expect(config.WELLNESS_DB_POOL_SIZE).toBe(5);
    expect(config.PORT).toBe(8080);
  });

  it("accepts a deployed configuration: own database, TLS on", () => {
    const config = loadWellnessConfig({
      NODE_ENV: "production",
      WELLNESS_DATABASE_URL: DEPLOYED_DSN,
      WELLNESS_DB_SSL: "true",
      WELLNESS_DB_POOL_SIZE: "3",
    });
    expect(config.WELLNESS_DATABASE_URL).toBe(DEPLOYED_DSN);
    expect(config.WELLNESS_DB_SSL).toBe(true);
    expect(config.WELLNESS_DB_POOL_SIZE).toBe(3);
  });
});

describe("configuration: fails closed", () => {
  it.each(["production", "staging"])("refuses %s without its own DSN", (env) => {
    expect(refusal({ NODE_ENV: env, WELLNESS_DB_SSL: "true" })).toContain(
      "WELLNESS_DATABASE_URL: is required",
    );
  });

  it("refuses production without TLS", () => {
    expect(refusal({ NODE_ENV: "production", WELLNESS_DATABASE_URL: DEPLOYED_DSN })).toContain(
      "WELLNESS_DB_SSL",
    );
  });

  it.each(["somnus_identity", "somnus_consent", "somnus_morpheo", "somnus_wellness_old", ""])(
    "refuses a DSN that names database %j, in any environment",
    (database) => {
      const message = refusal({
        WELLNESS_DATABASE_URL: `mysql://u:${SECRET}@127.0.0.1:3306/${database}`,
      });
      expect(message).toContain("must name the database somnus_wellness");
    },
  );

  it.each([
    ["not a URL", "not a url"],
    ["another scheme", `postgres://u:${SECRET}@127.0.0.1/somnus_wellness`],
  ])("refuses a DSN that is %s", (_label, value) => {
    expect(refusal({ WELLNESS_DATABASE_URL: value })).toContain("WELLNESS_DATABASE_URL");
  });

  it.each([
    ["NODE_ENV", "prod"],
    ["LOG_LEVEL", "verbose"],
    ["WELLNESS_DB_SSL", "yes"],
    ["WELLNESS_DB_POOL_SIZE", "0"],
    ["WELLNESS_DB_POOL_SIZE", "many"],
    ["PORT", "99999"],
  ])("refuses %s=%s", (key, value) => {
    expect(refusal({ [key]: value })).toContain(key);
  });

  it("never prints the DSN or its password", () => {
    const messages = [
      refusal({ NODE_ENV: "production", WELLNESS_DATABASE_URL: DEPLOYED_DSN }),
      refusal({ WELLNESS_DATABASE_URL: `mysql://u:${SECRET}@h/somnus_identity` }),
      refusal({ WELLNESS_DATABASE_URL: `postgres://u:${SECRET}@h/somnus_wellness` }),
    ];
    for (const message of messages) {
      expect(message).not.toContain(SECRET);
      expect(message).toContain("refusing to start");
    }
  });
});
