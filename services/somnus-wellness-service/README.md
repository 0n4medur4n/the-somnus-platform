# somnus-wellness-service

The Mi Sueño service (ADR 0034): the sixth Cloud Run service. NestJS 11 +
Fastify 5, Drizzle + mysql2, its own logical database `somnus_wellness`.

## Status

**Empty.** It answers `GET /health/live`, `GET /health/ready` and
`GET /version` (build info only), and nothing else: no Mi Sueño route, no
table, no test-account list. The routes arrive in later pull requests, contract
first (`packages/api-contracts/src/mi-sueno`).

No Cloud Run service exists for it yet. A merge builds and pushes its image;
publishing a revision needs its infrastructure first (ADR 0034 §6).

## Rules this service keeps (ADR 0034)

- **Reached only through the edge.** It calls no other service, publishes no
  event, task or Pub/Sub message, and uses no AI. `.dependency-cruiser.cjs` and
  `test/architecture/d1-wall.test.ts` enforce it.
- **Its own database only.** The configuration refuses a DSN that names any
  database but `somnus_wellness`, and `test/architecture/no-other-database.test.ts`
  refuses any other database, connection variable, DSN or table name in its code.
- **Fails closed.** `src/config/wellness.config.ts` validates the environment at
  startup. Outside development and test, `WELLNESS_DATABASE_URL` is required and
  `WELLNESS_DB_SSL` must be `true`; anything invalid stops the process. No error
  message contains the DSN.
- **Logs** are JSON lines through `@somnus/observability`, with extra redaction
  for connection strings and anything that could carry Mi Sueño content. The
  exception filter logs an error's name, never its message.
- **Min instances 0**, no warm-up. The pool is lazy; the probes do not touch the
  database.

## Configuration

| Variable | Default (development and test only) | Notes |
|---|---|---|
| `WELLNESS_DATABASE_URL` | local loopback `somnus_wellness` | Required elsewhere; must name `somnus_wellness` |
| `WELLNESS_DB_SSL` | `false` | Must be `true` outside development and test |
| `WELLNESS_DB_POOL_SIZE` | `5` | 1 to 20 |
| `NODE_ENV`, `PORT`, `LOG_LEVEL`, `LOG_FORMAT`, `SERVICE_VERSION`, `SERVICE_COMMIT` | as every service (`@somnus/config`) | |

## Database

Migrations live in `drizzle/`, each with a hand-written `.down.sql`. The only
one today, `0000_init`, creates no table: it starts the migration history.

```bash
pnpm --filter @somnus/wellness-service db:migrate        # up
pnpm --filter @somnus/wellness-service db:migrate:down   # down: guarded, see below
```

## Tests

```bash
pnpm --filter @somnus/wellness-service typecheck
pnpm --filter @somnus/wellness-service test:coverage      # 80 % overall, 90 % on src/domain
pnpm --filter @somnus/wellness-service test:integration   # needs local MySQL
pnpm --filter @somnus/wellness-service generate:openapi   # schemas/openapi/wellness-service.json
```

The integration setup and `db:migrate:down` drop tables. This service has its
own guard (`test/destructive-guard.ts`): they run only with
`SOMNUS_WELLNESS_ALLOW_DESTRUCTIVE_TESTS=1`, only against `somnus_wellness`, and
only on loopback. There is no host allowlist. In CI the target is a MySQL 8.4
container that dies with the run, and
`test/architecture/ci-destructive-guard-wiring.test.ts` proves the job keeps it
that way.
