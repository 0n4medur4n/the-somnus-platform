import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertScratchCluster,
  SCRATCH_TLS,
  type ScratchQuery,
  ScratchRefusal,
  scratchStep,
  scratchTarget,
  scrubbed,
} from "../tidb-scratch/scratch-guard.js";

/**
 * The guard of the manual TiDB scratch check. One block per rule; each block
 * has a case that passes and the cases that must be refused. Every message is
 * checked for the DSN's parts, and the guard must print nothing at all.
 */

const USER = "4xYzScratch.root";
const SECRET = "scratch-pw-never-printed-6b1d";
const HOST = "gateway01.eu-central-1.prod.aws.tidbcloud.com";
const DSN = `mysql://${USER}:${SECRET}@${HOST}:4000`;

const ok = (overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  SOMNUS_TIDB_SCRATCH_CHECK: "1",
  TIDB_SCRATCH_URL: DSN,
  TIDB_SCRATCH_CONFIRM_HOST: HOST,
  ...overrides,
});

let printed: string[];
beforeEach(() => {
  printed = [];
  const capture = (...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
    return true;
  };
  vi.spyOn(process.stdout, "write").mockImplementation(capture as never);
  vi.spyOn(process.stderr, "write").mockImplementation(capture as never);
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation(capture);
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  // The guard prints nothing, refused or not.
  expect(printed).toEqual([]);
});

function expectClean(text: string): void {
  for (const part of [DSN, SECRET, USER, HOST, "4xYzScratch", "tidbcloud"]) {
    expect(text, `the text contains ${part}`).not.toContain(part);
  }
}

function refusal(env: NodeJS.ProcessEnv): string {
  try {
    scratchTarget(env);
  } catch (error) {
    expect(error).toBeInstanceOf(ScratchRefusal);
    const message = (error as Error).message;
    expectClean(message);
    return message;
  }
  throw new Error("the target was accepted");
}

describe("the accepted target", () => {
  it("connects with the DSN's parts, TLS verified, no database, no multiple statements", () => {
    const options = scratchTarget(ok()).connection();
    expect(options).toMatchObject({ host: HOST, port: 4000, user: USER, password: SECRET });
    expect(options.ssl).toEqual(SCRATCH_TLS);
    expect(options).not.toHaveProperty("database");
    expect(options.multipleStatements).toBe(false);
  });

  it("names only the two scratch databases", () => {
    const target = scratchTarget(ok());
    expect(target.connection("somnus_wellness").database).toBe("somnus_wellness");
    expect(new URL(target.url("somnus_consent_scratch")).pathname).toBe("/somnus_consent_scratch");
    expect(() => target.url("somnus_identity" as never)).toThrow(ScratchRefusal);
    expect(() => target.connection("somnus_consent" as never)).toThrow(ScratchRefusal);
  });
});

describe("rule 1: opt-in is SOMNUS_TIDB_SCRATCH_CHECK=1 exactly", () => {
  it.each([undefined, "", "0", "true", "yes", " 1", "1 ", "01"])("refuses %j", (value) => {
    expect(refusal(ok({ SOMNUS_TIDB_SCRATCH_CHECK: value }))).toContain(
      'SOMNUS_TIDB_SCRATCH_CHECK is not exactly "1"',
    );
  });
});

describe("rule 2: the DSN comes from TIDB_SCRATCH_URL only, and names no database", () => {
  it("never falls back to a service variable", () => {
    const env = ok({
      TIDB_SCRATCH_URL: undefined,
      WELLNESS_DATABASE_URL: DSN,
      CONSENT_DATABASE_URL: DSN,
      DATABASE_URL: DSN,
      PASSKEY_LOCK_TEST_URL: DSN,
    });
    expect(refusal(env)).toContain("TIDB_SCRATCH_URL is not set");
    expect(refusal({ ...env, TIDB_SCRATCH_URL: "" })).toContain("TIDB_SCRATCH_URL is not set");
  });

  it.each([
    [`${DSN}/somnus_wellness`, "must name no database"],
    [`${DSN}/test`, "must name no database"],
    [`${DSN}/?ssl=false`, "must carry no options"],
    [`${DSN}?ssl={"rejectUnauthorized":false}`, "must carry no options"],
    [`postgres://${USER}:${SECRET}@${HOST}:4000`, "must use the mysql:// scheme"],
    [`mysql://${HOST}:4000`, "names no user"],
    ["not a url", "is not a connection URL"],
  ])("refuses %s", (url, reason) => {
    expect(refusal(ok({ TIDB_SCRATCH_URL: url }))).toContain(reason);
  });
});

describe("rule 3: TLS always, never loopback, and the host confirmed by hand", () => {
  it("TLS is in every connection and cannot be turned off", () => {
    const target = scratchTarget(ok());
    for (const options of [target.connection(), target.connection("somnus_wellness", 22)]) {
      expect(options.ssl).toEqual({ minVersion: "TLSv1.2", rejectUnauthorized: true });
    }
  });

  it.each(["localhost", "127.0.0.1", "127.10.0.3", "[::1]", "0.0.0.0", "db.localhost"])(
    "refuses the loopback host %s",
    (host) => {
      const env = ok({
        TIDB_SCRATCH_URL: `mysql://${USER}:${SECRET}@${host}:4000`,
        TIDB_SCRATCH_CONFIRM_HOST: host,
      });
      expect(refusal(env)).toContain("the host is loopback or empty");
    },
  );

  it.each([
    undefined,
    "",
    "gateway01.eu-central-1.prod.aws.tidbcloud.co",
    `${HOST}.`,
    ` ${HOST}`,
    "gateway02.eu-central-1.prod.aws.tidbcloud.com",
  ])("refuses a confirmation that is not the host: %j", (confirm) => {
    expect(refusal(ok({ TIDB_SCRATCH_CONFIRM_HOST: confirm }))).toContain(
      "TIDB_SCRATCH_CONFIRM_HOST does not match the host",
    );
  });
});

/** A fake admin connection: answers by statement and records the order. */
function server(answers: { databases?: string[]; version?: string; cipher?: string }): {
  query: ScratchQuery;
  asked: string[];
} {
  const asked: string[] = [];
  const query: ScratchQuery = async (sql) => {
    asked.push(sql);
    if (sql === "SHOW DATABASES") {
      return (answers.databases ?? ["INFORMATION_SCHEMA", "mysql", "test"]).map((name) => ({
        Database: name,
      }));
    }
    if (sql.startsWith("SELECT VERSION()")) {
      return [{ version: answers.version ?? "8.0.11-TiDB-v7.5.2-serverless" }];
    }
    if (sql.includes("Ssl_cipher")) {
      return [{ Variable_name: "Ssl_cipher", Value: answers.cipher ?? "TLS_AES_128_GCM_SHA256" }];
    }
    throw new Error(`unexpected statement: ${sql}`);
  };
  return { query, asked };
}

describe("rule 4: SHOW DATABASES first, and no somnus_ database may exist", () => {
  it("an empty TiDB cluster passes, and SHOW DATABASES is the first statement", async () => {
    const fake = server({});
    expect(await assertScratchCluster(fake.query)).toEqual({
      version: "8.0.11-TiDB-v7.5.2-serverless",
    });
    expect(fake.asked[0]).toBe("SHOW DATABASES");
  });

  it.each([
    ["somnus_identity"],
    ["somnus_consent"],
    ["somnus_wellness"],
    ["somnus_consent_scratch"],
    ["SOMNUS_REPORTING"],
    ["somnus_"],
  ])("refuses a cluster that has %s, before asking anything else", async (name) => {
    const fake = server({ databases: ["mysql", name, "test"] });
    await expect(assertScratchCluster(fake.query)).rejects.toThrow(
      "a database named somnus_* already exists",
    );
    expect(fake.asked).toEqual(["SHOW DATABASES"]);
  });

  it("a name that only contains somnus is fine", async () => {
    await expect(
      assertScratchCluster(server({ databases: ["my_somnus_test"] }).query),
    ).resolves.toBeDefined();
  });
});

describe("rule 5: the server must be TiDB, and the session encrypted", () => {
  it.each(["8.4.3", "8.0.39-MariaDB", "", "tidb-lowercase"])(
    "refuses VERSION() %j",
    async (version) => {
      await expect(assertScratchCluster(server({ version }).query)).rejects.toThrow(
        "the server does not report TiDB in VERSION()",
      );
    },
  );

  it("refuses a session without a TLS cipher", async () => {
    await expect(assertScratchCluster(server({ cipher: "" }).query)).rejects.toThrow(
      "the session is not encrypted",
    );
  });
});

describe("errors leave without the DSN", () => {
  const driver = Object.assign(
    new Error(`Access denied for user '${USER}'@'${HOST}' (using password: YES) ${DSN}`),
    { code: "ER_ACCESS_DENIED_ERROR", errno: 1045 },
  );

  it("a driver error keeps its class, code and number only", () => {
    const message = scrubbed(driver).message;
    expect(message).toBe("database error: Error (ER_ACCESS_DENIED_ERROR 1045)");
    expectClean(message);
    expect(scrubbed(Object.assign(new Error(HOST), { code: SECRET })).message).toBe(
      "database error: Error",
    );
    expect(scrubbed(undefined).message).toBe("database error: undefined");
  });

  it("a refusal and an assertion pass through as they are", () => {
    const refused = new ScratchRefusal("x");
    expect(scrubbed(refused)).toBe(refused);
    const assertion = Object.assign(new Error("expected 1 to be 2"), { name: "AssertionError" });
    expect(scrubbed(assertion)).toBe(assertion);
  });

  it("a failing step rejects scrubbed", async () => {
    await expect(scratchStep(async () => Promise.reject(driver))).rejects.toThrow(
      "database error: Error (ER_ACCESS_DENIED_ERROR 1045)",
    );
    expect(await scratchStep(async () => 7)).toBe(7);
  });
});
