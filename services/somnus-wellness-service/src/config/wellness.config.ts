import { SomnusConfigSchema } from "@somnus/config";
import { z } from "zod";

/**
 * The wellness service's configuration (ADR 0034 §1, §3). Validated once, at
 * startup, and the process refuses to start on anything it cannot accept: fail
 * closed, never a best guess.
 *
 * - The base fields are the shared ones every service carries
 *   (`@somnus/config`), minus SERVICE_NAME, which this service fixes itself.
 * - The database is `somnus_wellness` and nothing else (ADR 0034 §3). A DSN that
 *   names any other database is refused, so a wrong secret cannot point this
 *   service at another service's data.
 * - Outside development and test the DSN has no default and TLS is mandatory:
 *   a deployed revision that was not handed its own database does not start.
 *
 * No message produced here ever contains the DSN: it carries a password.
 */

export const WELLNESS_SERVICE_NAME = "somnus-wellness-service";
export const WELLNESS_DATABASE = "somnus_wellness";

/** Local docker-compose and CI only (loopback). Never used outside development and test. */
export const WELLNESS_LOCAL_DSN = `mysql://root:rootpw@127.0.0.1:3306/${WELLNESS_DATABASE}`;

const LOCAL_ENVIRONMENTS: ReadonlySet<string> = new Set(["development", "test"]);

const DsnSchema = z.string().superRefine((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: "custom", message: "is not a connection URL" });
    return;
  }
  if (url.protocol !== "mysql:") {
    ctx.addIssue({ code: "custom", message: "must use the mysql:// scheme" });
  }
  if (url.hostname.length === 0) {
    ctx.addIssue({ code: "custom", message: "names no host" });
  }
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (database !== WELLNESS_DATABASE) {
    ctx.addIssue({ code: "custom", message: `must name the database ${WELLNESS_DATABASE}` });
  }
});

export const WellnessConfigSchema = SomnusConfigSchema.omit({ SERVICE_NAME: true })
  .extend({
    WELLNESS_DATABASE_URL: DsnSchema.optional(),
    WELLNESS_DB_POOL_SIZE: z.coerce.number().int().min(1).max(20).default(5),
    // z.coerce.boolean() turns "false" into true; an enum cannot.
    WELLNESS_DB_SSL: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
  })
  .superRefine((config, ctx) => {
    if (LOCAL_ENVIRONMENTS.has(config.NODE_ENV)) return;
    if (config.WELLNESS_DATABASE_URL === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["WELLNESS_DATABASE_URL"],
        message: `is required when NODE_ENV is ${config.NODE_ENV}`,
      });
    }
    if (!config.WELLNESS_DB_SSL) {
      ctx.addIssue({
        code: "custom",
        path: ["WELLNESS_DB_SSL"],
        message: `must be "true" when NODE_ENV is ${config.NODE_ENV}`,
      });
    }
  })
  .transform((config) => ({
    ...config,
    WELLNESS_DATABASE_URL: config.WELLNESS_DATABASE_URL ?? WELLNESS_LOCAL_DSN,
  }));

export type WellnessConfig = z.output<typeof WellnessConfigSchema>;

/** Thrown instead of starting. Its message names fields and rules, never values. */
export class WellnessConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WellnessConfigError";
  }
}

export function loadWellnessConfig(env: NodeJS.ProcessEnv = process.env): WellnessConfig {
  const result = WellnessConfigSchema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new WellnessConfigError(
      `invalid configuration for ${WELLNESS_SERVICE_NAME}; refusing to start:\n${issues}`,
    );
  }
  return result.data;
}
