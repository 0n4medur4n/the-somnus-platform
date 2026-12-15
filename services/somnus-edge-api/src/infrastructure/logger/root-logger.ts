import { createLogger, type Logger } from "@somnus/observability";

/**
 * The service's root structured logger. Moved here from app.module.ts,
 * unchanged, so a feature module can provide it without importing the root
 * module (which imports every feature module).
 */
export const ROOT_LOGGER: Logger = createLogger({
  service: {
    name: "somnus-edge-api",
    env: process.env["NODE_ENV"] ?? "development",
    version: process.env["SERVICE_VERSION"] ?? "0.0.0",
    commit: process.env["SERVICE_COMMIT"] ?? "local",
  },
  correlationId: "bootstrap",
  level: (process.env["LOG_LEVEL"] as "debug" | "info" | "warn" | "error" | undefined) ?? "info",
});
