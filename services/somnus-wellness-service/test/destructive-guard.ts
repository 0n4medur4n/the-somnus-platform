/**
 * The wellness service's OWN interlock on destructive test setup (ADR 0034 test
 * 8). The identity guard does not cover this suite: it knows other database
 * names and another opt-in variable, and it is not changed here.
 *
 * The integration setup and `db:migrate:down` drop tables. Before either opens a
 * pool, all three conditions must hold, or nothing happens:
 *
 * 1. **Explicit opt-in.** `SOMNUS_WELLNESS_ALLOW_DESTRUCTIVE_TESTS` is exactly
 *    `"1"`. Running a test command is never enough on its own. The name is
 *    distinct from identity's, so setting one never arms the other.
 * 2. **One database.** Only `somnus_wellness`.
 * 3. **Loopback only.** There is no host allowlist at all: a database this
 *    suite may destroy is a container that dies with the run. Production uses
 *    the same database name, so this is the condition that keeps it safe.
 *
 * A refusal names the host and the database, never the userinfo.
 */

export const WELLNESS_DESTRUCTIVE_OPT_IN_ENV = "SOMNUS_WELLNESS_ALLOW_DESTRUCTIVE_TESTS";

/** The only database this suite owns. */
export const WELLNESS_DESTRUCTIVE_DATABASE = "somnus_wellness";

/** Hosts that cannot be production by construction. */
export const WELLNESS_LOOPBACK_HOSTS: ReadonlyArray<string> = [
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
];

export class WellnessDestructiveGuardError extends Error {
  constructor(reason: string) {
    super(
      `Refusing to drop tables: ${reason}. See services/somnus-wellness-service/test/destructive-guard.ts.`,
    );
    this.name = "WellnessDestructiveGuardError";
  }
}

/** Throws unless the target is disposable. Call it before opening any pool. */
export function assertWellnessDestructiveTarget(
  dsn: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (env[WELLNESS_DESTRUCTIVE_OPT_IN_ENV] !== "1") {
    throw new WellnessDestructiveGuardError(`${WELLNESS_DESTRUCTIVE_OPT_IN_ENV} is not set to "1"`);
  }

  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    // The DSN is not echoed: it carries a password.
    throw new WellnessDestructiveGuardError("the connection string could not be parsed");
  }

  const host = url.hostname.toLowerCase();
  const database = decodeURIComponent(url.pathname.replace(/^\//, "")).trim();

  if (database !== WELLNESS_DESTRUCTIVE_DATABASE) {
    throw new WellnessDestructiveGuardError(
      `database "${database}" is not ${WELLNESS_DESTRUCTIVE_DATABASE}`,
    );
  }
  if (!WELLNESS_LOOPBACK_HOSTS.includes(host)) {
    throw new WellnessDestructiveGuardError(
      `host "${host}" is not loopback; this suite only ever destroys a local container`,
    );
  }
}
