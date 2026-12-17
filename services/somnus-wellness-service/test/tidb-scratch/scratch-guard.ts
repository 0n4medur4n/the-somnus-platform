import type { PoolOptions } from "mysql2/promise";

/**
 * The guard of the MANUAL TiDB compatibility check (docs/runbooks/tidb-scratch-check.md).
 * It is the only way that check reaches a database, and it lets it reach one
 * thing: an EMPTY throwaway TiDB Cloud cluster that the owner named twice.
 *
 * Static rules, checked before any connection (`scratchTarget`):
 *
 * 1. Opt-in: SOMNUS_TIDB_SCRATCH_CHECK is exactly "1".
 * 2. The DSN comes from TIDB_SCRATCH_URL and nowhere else (never
 *    WELLNESS_DATABASE_URL or any other service variable). It is an admin DSN
 *    that names no database and carries no query string.
 * 3. TLS is always on and verified (there is no switch to turn it off), the
 *    host is not loopback, and TIDB_SCRATCH_CONFIRM_HOST equals the host.
 *
 * Rules on the live connection, before anything else runs (`assertScratchCluster`):
 *
 * 4. SHOW DATABASES first. Any database whose name starts with somnus_ means
 *    this is not a scratch cluster: refuse. The check itself creates only
 *    somnus_wellness and somnus_consent_scratch, and drops them at the end.
 * 5. SELECT VERSION() must contain "TiDB". Then the session must be encrypted.
 *
 * Nothing here prints, and no message names the DSN, host, user or password.
 * Database errors leave through `scrubbed`, which keeps the class and code only.
 * Shared by the identity half of the check (consent 0007), which imports this file.
 */

export const SCRATCH_OPT_IN_ENV = "SOMNUS_TIDB_SCRATCH_CHECK";
export const SCRATCH_URL_ENV = "TIDB_SCRATCH_URL";
export const SCRATCH_CONFIRM_HOST_ENV = "TIDB_SCRATCH_CONFIRM_HOST";

/** The only databases the check creates (and drops). */
export const SCRATCH_DATABASES = ["somnus_wellness", "somnus_consent_scratch"] as const;
export type ScratchDatabase = (typeof SCRATCH_DATABASES)[number];

/** The prefix no database of a scratch cluster may carry before the check starts. */
export const PLATFORM_DATABASE_PREFIX = "somnus_";

/** TLS 1.2 or later, certificate verified. Every connection gets it; nothing can switch it off. */
export const SCRATCH_TLS = Object.freeze({ minVersion: "TLSv1.2", rejectUnauthorized: true });

export class ScratchRefusal extends Error {
  constructor(reason: string) {
    super(`TiDB scratch check refused: ${reason}.`);
    this.name = "ScratchRefusal";
  }
}

export type ScratchTarget = {
  /** mysql2 options: the admin connection (no database), or one scratch database. */
  connection(database?: ScratchDatabase, connectionLimit?: number): PoolOptions;
  /** A DSN for one scratch database, for code that takes a URL. Never print it. */
  url(database: ScratchDatabase): string;
};

function isLoopback(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "");
  return (
    bare === "localhost" ||
    bare.endsWith(".localhost") ||
    bare === "::1" ||
    bare === "0.0.0.0" ||
    bare === "::" ||
    /^127\./.test(bare) ||
    /^::ffff:127\./.test(bare)
  );
}

/** Rules 1 to 3. Opens nothing. */
export function scratchTarget(env: NodeJS.ProcessEnv): ScratchTarget {
  if (env[SCRATCH_OPT_IN_ENV] !== "1") {
    throw new ScratchRefusal(`${SCRATCH_OPT_IN_ENV} is not exactly "1"`);
  }

  const raw = env[SCRATCH_URL_ENV];
  if (raw === undefined || raw === "") {
    throw new ScratchRefusal(`${SCRATCH_URL_ENV} is not set`);
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ScratchRefusal(`${SCRATCH_URL_ENV} is not a connection URL`);
  }
  if (url.protocol !== "mysql:") {
    throw new ScratchRefusal(`${SCRATCH_URL_ENV} must use the mysql:// scheme`);
  }
  if (url.pathname !== "" && url.pathname !== "/") {
    throw new ScratchRefusal(`${SCRATCH_URL_ENV} must name no database`);
  }
  if (url.search !== "" || url.hash !== "") {
    throw new ScratchRefusal(`${SCRATCH_URL_ENV} must carry no options`);
  }
  if (url.username === "") {
    throw new ScratchRefusal(`${SCRATCH_URL_ENV} names no user`);
  }

  const host = url.hostname;
  if (host === "" || isLoopback(host)) {
    throw new ScratchRefusal(
      "the host is loopback or empty; the check runs only against TiDB Cloud",
    );
  }
  if (env[SCRATCH_CONFIRM_HOST_ENV] !== host) {
    throw new ScratchRefusal(`${SCRATCH_CONFIRM_HOST_ENV} does not match the host`);
  }

  const port = url.port === "" ? 4000 : Number(url.port);
  const user = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);

  return {
    connection(database, connectionLimit = 4) {
      return {
        host,
        port,
        user,
        password,
        ...(database === undefined ? {} : { database: scratchDatabase(database) }),
        ssl: { ...SCRATCH_TLS },
        connectionLimit,
        multipleStatements: false,
      };
    },
    url(database) {
      const named = new URL(raw);
      named.pathname = `/${scratchDatabase(database)}`;
      return named.toString();
    },
  };
}

function scratchDatabase(name: string): ScratchDatabase {
  if (!(SCRATCH_DATABASES as ReadonlyArray<string>).includes(name)) {
    throw new ScratchRefusal("only the two scratch databases can be named");
  }
  return name as ScratchDatabase;
}

/** Runs one statement on the admin connection and returns its rows. */
export type ScratchQuery = (sql: string) => Promise<Array<Record<string, unknown>>>;

/**
 * Rules 4 and 5, on the admin connection, before the check does anything else.
 * Returns the server version (a non-secret fact).
 */
export async function assertScratchCluster(query: ScratchQuery): Promise<{ version: string }> {
  const databases = (await query("SHOW DATABASES")).map((row) => String(Object.values(row)[0]));
  if (databases.some((name) => name.toLowerCase().startsWith(PLATFORM_DATABASE_PREFIX))) {
    throw new ScratchRefusal(
      `a database named ${PLATFORM_DATABASE_PREFIX}* already exists, so this is not an empty scratch cluster`,
    );
  }

  const version = String((await query("SELECT VERSION() AS version"))[0]?.["version"] ?? "");
  if (!version.includes("TiDB")) {
    throw new ScratchRefusal("the server does not report TiDB in VERSION()");
  }

  const cipher = (await query("SHOW SESSION STATUS LIKE 'Ssl_cipher'"))[0]?.["Value"];
  if (typeof cipher !== "string" || cipher === "") {
    throw new ScratchRefusal("the session is not encrypted");
  }
  return { version };
}

/**
 * What may leave the check when something fails: a refusal or an assertion as
 * it is (neither carries a secret), anything else as its class and driver
 * code. A driver message can name the user and the host, so it never leaves.
 */
export function scrubbed(error: unknown): Error {
  if (error instanceof ScratchRefusal) return error;
  if (error instanceof Error && error.name === "AssertionError") return error;
  const name = error instanceof Error ? error.constructor.name : typeof error;
  const { code, errno } = (error ?? {}) as { code?: unknown; errno?: unknown };
  const parts = [
    typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : undefined,
    typeof errno === "number" ? String(errno) : undefined,
  ].filter((part) => part !== undefined);
  return new Error(`database error: ${name}${parts.length > 0 ? ` (${parts.join(" ")})` : ""}`);
}

/** Runs one step of the check; a failure leaves scrubbed. */
export async function scratchStep<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw scrubbed(error);
  }
}
