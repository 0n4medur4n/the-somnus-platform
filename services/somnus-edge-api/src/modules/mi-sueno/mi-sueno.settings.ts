import { MiSuenoTestAccountListSchema, UUIDv7Schema } from "@somnus/api-contracts";
import type { Logger } from "@somnus/observability";
import { LOCAL_ENVIRONMENTS } from "../../config/edge-config.js";

/** The three variables that switch Mi Sueño on in the edge (ADR 0034 §2, §8). */
export const WELLNESS_BASE_URL_ENV = "WELLNESS_BASE_URL";
export const WELLNESS_AUDIENCE_ENV = "WELLNESS_AUDIENCE";
export const MI_SUENO_TEST_ACCOUNTS_ENV = "MI_SUENO_TEST_ACCOUNTS";

/** DI token for the module logger (the service root logger; replaced in tests). */
export const MI_SUENO_LOGGER = Symbol("MI_SUENO_LOGGER");

/** DI token for the settings, read once when the module starts. */
export const MI_SUENO_SETTINGS = Symbol("MI_SUENO_SETTINGS");

/**
 * Mi Sueño in the edge is either off, for everyone, or on for the listed test
 * accounts only. There is no third state.
 */
export type MiSuenoSettings =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      readonly baseUrl: string;
      readonly audience: string;
      readonly listed: ReadonlySet<string>;
    };

const OFF: MiSuenoSettings = Object.freeze({ enabled: false });

/**
 * Reads the Mi Sueño settings without ever stopping the edge, which is live
 * with real users. These variables are deliberately not in `EdgeConfigSchema`:
 * a bad value there would refuse to start the whole service.
 *
 * - `WELLNESS_BASE_URL` or `WELLNESS_AUDIENCE` missing or empty: off. That is
 *   the state of every deployed edge until the Terraform task, so it logs
 *   nothing and the edge behaves exactly as before.
 * - `WELLNESS_BASE_URL` not an http(s) URL, or not https outside development
 *   and test: off, and one error line naming the variable, never its value.
 * - `MI_SUENO_TEST_ACCOUNTS` missing, empty or `off`: off. Malformed (anything
 *   the contracts schema refuses: an email, a duplicate, an id that is not a
 *   UUIDv7): off, and one error line naming the variable, never its value
 *   (owner decision C9).
 */
export function readMiSuenoSettings(env: NodeJS.ProcessEnv, logger: Logger): MiSuenoSettings {
  const listed = readTestAccounts(env[MI_SUENO_TEST_ACCOUNTS_ENV], logger);
  const baseUrl = readBaseUrl(env[WELLNESS_BASE_URL_ENV], env["NODE_ENV"], logger);
  const audience = env[WELLNESS_AUDIENCE_ENV]?.trim() ?? "";
  if (baseUrl === null || audience === "" || listed.size === 0) return OFF;
  return Object.freeze({ enabled: true, baseUrl, audience, listed });
}

function readTestAccounts(raw: string | undefined, logger: Logger): ReadonlySet<string> {
  if (raw === undefined) return new Set();
  const parsed = MiSuenoTestAccountListSchema.safeParse(raw);
  if (!parsed.success) {
    logger.error(`${MI_SUENO_TEST_ACCOUNTS_ENV} is malformed; Mi Sueño is off for everyone`);
    return new Set();
  }
  return new Set(parsed.data);
}

function readBaseUrl(
  raw: string | undefined,
  nodeEnv: string | undefined,
  logger: Logger,
): string | null {
  const value = raw?.trim() ?? "";
  if (value === "") return null;
  const local = LOCAL_ENVIRONMENTS.includes(nodeEnv ?? "");
  let protocol: string;
  try {
    protocol = new URL(value).protocol;
  } catch {
    protocol = "";
  }
  const allowed = local ? ["https:", "http:"] : ["https:"];
  if (!allowed.includes(protocol)) {
    logger.error(`${WELLNESS_BASE_URL_ENV} is not a valid URL here; Mi Sueño is off for everyone`);
    return null;
  }
  return value;
}

/**
 * A Somnus user id in its one canonical spelling: a UUIDv7 in lowercase. The
 * wellness service refuses anything else with 401, and the edge never folds
 * case to make an id fit (the id is compared byte for byte downstream).
 */
export function isCanonicalUserId(value: string): boolean {
  return UUIDv7Schema.safeParse(value).success && value === value.toLowerCase();
}
