import { createLogger, type Logger, type RedactionOptions } from "@somnus/observability";
import { WELLNESS_SERVICE_NAME, type WellnessConfig } from "../../config/wellness.config.js";

/**
 * Keys this service redacts on top of the shared list in `@somnus/observability`
 * (passwords, tokens, cookies, sessions, health fields). Mi Sueño data is health
 * data (ADR 0034, ADR 0035), so anything that could carry an entry's content or a
 * connection string is redacted by key name, before a line is written.
 */
export const WELLNESS_REDACTION: RedactionOptions = Object.freeze({
  extraPatterns: Object.freeze([
    /database[_-]?url/i,
    /dsn/i,
    /payload/i,
    /^body$/i,
    /note/i,
    /diary/i,
    /device[_-]?secret/i,
  ]),
});

type LoggerConfig = Pick<
  WellnessConfig,
  "NODE_ENV" | "SERVICE_VERSION" | "SERVICE_COMMIT" | "LOG_LEVEL" | "LOG_FORMAT"
>;

/** One JSON line per event, redacted (build plan §17). */
export function createWellnessLogger(config: LoggerConfig, write?: (line: string) => void): Logger {
  return createLogger({
    service: {
      name: WELLNESS_SERVICE_NAME,
      env: config.NODE_ENV,
      version: config.SERVICE_VERSION,
      commit: config.SERVICE_COMMIT,
    },
    correlationId: "bootstrap",
    level: config.LOG_LEVEL,
    format: config.LOG_FORMAT,
    redaction: WELLNESS_REDACTION,
    ...(write ? { write } : {}),
  });
}
