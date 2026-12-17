/**
 * The migration job entry point (ADR 0034 §3): `node dist/migrate.js`.
 * Applies the somnus_wellness migrations up and exits; non-zero on any failure.
 * See src/infrastructure/db/migrate-command.ts and docs/runbooks/wellness-migrate.md.
 */
import { runWellnessMigrateCommand } from "./infrastructure/db/migrate-command.js";

process.exitCode = await runWellnessMigrateCommand(process.env);
