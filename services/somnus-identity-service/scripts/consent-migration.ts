/**
 * Decisions for the consent-only migration command. No connection lives here:
 * the command prints the host and database name, and refuses, before it opens one.
 *
 * Drizzle does not compare hashes to decide what is pending. It stores
 * sha256(file) and the journal `when` as `created_at`, then runs every journal
 * entry whose `when` is greater than the latest `created_at`.
 */

export class ConsentMigrationRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConsentMigrationRefusal";
  }
}

export type ConsentTarget = {
  readonly host: string;
  readonly port: string;
  readonly database: "somnus_consent";
  readonly ssl: boolean;
  /** Passed to the driver. Never written to the output. */
  readonly url: string;
};

export type JournalEntry = {
  readonly tag: string;
  readonly when: number;
};

const CONSENT_DATABASE = "somnus_consent";

export function readConsentTarget(env: NodeJS.ProcessEnv): ConsentTarget {
  if (env.DATABASE_URL !== undefined) {
    throw new ConsentMigrationRefusal(
      "DATABASE_URL is set. Unset it in this window. This command only opens somnus_consent.",
    );
  }
  const raw = env.CONSENT_DATABASE_URL;
  if (!raw) {
    throw new ConsentMigrationRefusal("CONSENT_DATABASE_URL is not set.");
  }
  const sslRaw = env.CONSENT_DB_SSL;
  if (sslRaw !== "true" && sslRaw !== "false") {
    throw new ConsentMigrationRefusal("CONSENT_DB_SSL must be true or false.");
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConsentMigrationRefusal("CONSENT_DATABASE_URL could not be parsed.");
  }
  if (url.protocol !== "mysql:") {
    throw new ConsentMigrationRefusal("CONSENT_DATABASE_URL must be a mysql address.");
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, "").replace(/\/$/, ""));
  if (!url.hostname) {
    throw new ConsentMigrationRefusal("CONSENT_DATABASE_URL names no host.");
  }
  if (database !== CONSENT_DATABASE) {
    throw new ConsentMigrationRefusal("The database name is not somnus_consent.");
  }

  return {
    host: url.hostname,
    port: url.port || "default",
    database: CONSENT_DATABASE,
    ssl: sslRaw === "true",
    url: raw,
  };
}

export function targetLine(
  target: Pick<ConsentTarget, "host" | "port" | "database" | "ssl">,
): string {
  return `target host=${target.host} port=${target.port} database=${target.database} ssl=${target.ssl}`;
}

/** Journal entries Drizzle will run: `when` strictly greater than the latest created_at. */
export function pendingTags(
  entries: readonly JournalEntry[],
  lastCreatedAt: number | null,
): string[] {
  return entries
    .filter((entry) => lastCreatedAt === null || entry.when > lastCreatedAt)
    .map((entry) => entry.tag);
}
