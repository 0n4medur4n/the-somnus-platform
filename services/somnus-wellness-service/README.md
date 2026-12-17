# somnus-wellness-service

The Mi Sueño service (ADR 0034): the sixth Cloud Run service. NestJS 11 +
Fastify 5, Drizzle + mysql2, its own logical database `somnus_wellness`.

## Status

**Sync core (B2 PR 3).** The receive order, the device check, the
test-account list and the erase are built; **no write kind is registered**
(owner decision C6), so every item is answered `refused` with `UNKNOWN_KIND`
until a later phase adds one, with its own table, payload schema and tests.

| Route | Who | Gated by the test list |
|---|---|---|
| `GET /health/live` | probe | no |
| `GET /health/ready` | probe; pings the database, 503 if it cannot | no |
| `GET /version` | anyone | no |
| `POST /internal/v1/mi-sueno/sync` | the edge, for the person in `x-somnus-actor-id` | yes |
| `GET /internal/v1/mi-sueno/state?deviceId=` | same | yes |
| `POST /internal/v1/mi-sueno/erase` | same | **no**: a de-listed account must still be erasable |
| `POST /internal/v1/mi-sueno/devices/status` | anonymous: device id and secret only | no |

Contracts: `packages/api-contracts/src/mi-sueno`. A person not on the list gets
404, the answer of a route that does not exist.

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
- **Min instances 0**, no warm-up. The pool is lazy; liveness never touches the
  database, readiness runs `SELECT 1` when it is asked.
- **One write path.** `src/modules/mi-sueno/sync.service.ts` is the only code
  that assigns a receive position, records a processed key or runs a write
  kind (`test/architecture/single-write-path.test.ts`).
- **Every repository method takes a `PersonScope` first** and filters by it
  (`test/architecture/person-scope.test.ts`). One exemption, by name:
  `device-status.repository.ts`, the anonymous device-status read, which has no
  person to scope by.

## How sync works (ADR 0036 §2, §4)

One transaction per request, at READ COMMITTED:

1. Lock the person's row in `person_sequences` (created on first use). One
   person's writes apply one at a time; other people are not blocked.
2. Find the device. An unknown device id is registered for the person on its
   first sync (the service stores a SHA-256 hash of its 32-byte random secret,
   never the secret, and compares in constant time). A wrong secret, or a
   device id that belongs to someone else, refuses the whole request with 401.
3. Decide each item in device order: at or below the device's high-water mark,
   `replayed`; beyond the next number, `refused` with `SEQUENCE_GAP`; the next
   number with a known key, `replayed`; otherwise apply. An unknown kind or an
   invalid payload is refused, consumes its number, and gets no position. A
   retry of it (same key, number already consumed) repeats those two
   deterministic checks and gets the same refusal; no result is stored.
4. An applied item takes `last_position + 1` (no AUTO_INCREMENT, no clock), runs
   its kind's handler, and its key is recorded.
5. Store the new high-water mark and drop the keys older than the device's last
   1,000 items; older replays are caught by the high-water mark.

Nothing about an item (kind, payload, ids) is ever logged. The request log
line holds the method and the path, without the query string.

## Test-account list (ADR 0034 §8)

`MI_SUENO_TEST_ACCOUNTS`: comma-separated UUIDv7 user ids, or `off`. Read once
at startup with the contracts schema. Missing, empty or `off`: off for
everyone. Malformed (an email, a duplicate, anything not a UUIDv7): off for
everyone, and one error line that names the variable and nothing from its
value. It is configuration, never committed.

## Configuration

| Variable | Default (development and test only) | Notes |
|---|---|---|
| `WELLNESS_DATABASE_URL` | local loopback `somnus_wellness` | Required elsewhere; must name `somnus_wellness` |
| `WELLNESS_DB_SSL` | `false` | Must be `true` outside development and test |
| `WELLNESS_DB_POOL_SIZE` | `5` | 1 to 20 |
| `MI_SUENO_TEST_ACCOUNTS` | unset: off for everyone | See above |
| `NODE_ENV`, `PORT`, `LOG_LEVEL`, `LOG_FORMAT`, `SERVICE_VERSION`, `SERVICE_COMMIT` | as every service (`@somnus/config`) | |

## Database

Migrations live in `drizzle/`, each with a hand-written `.down.sql`.
`0000_init` creates no table. `0001_sync_core` creates:

| Table | Columns | Keys |
|---|---|---|
| `person_sequences` | `user_id`, `last_position` (bigint) | PK `user_id` |
| `devices` | `device_id` (UUIDv4), `user_id`, `secret_hash` (SHA-256 hex), `max_device_seq` | PK `device_id`; index `user_id` |
| `idempotency_records` | `user_id`, `device_id`, `idempotency_key`, `device_seq`, `position` | PK (`user_id`, `device_id`, `idempotency_key`); index (`user_id`, `device_id`, `device_seq`); unique (`user_id`, `position`) |

No table has a date or time column, and `idempotency_records` holds no kind,
payload or result (ADR 0036 test 6). Every table has `user_id`; the erase reads
the tables from the Drizzle schema, so a new table is erased without another
list to keep.

Every id and key column (`user_id`, `device_id`, `idempotency_key`,
`secret_hash`) is `utf8mb4_bin`: compared byte for byte, the same on CI's MySQL
8.4 (whose default is case-insensitive) and on TiDB. The contracts accept ids
only in canonical lowercase and refuse uppercase, and the actor id from the
edge is refused unless it is lowercase, so one id has one spelling.

### TiDB prerequisites

Before any real use, the owner checks two things with read-only queries in the
TiDB console (nothing in this repository runs them):

1. The transaction mode is pessimistic: `SELECT @@tidb_txn_mode;` must answer
   `pessimistic`. The receive order relies on `SELECT … FOR UPDATE` blocking,
   on READ COMMITTED taking effect, and on duplicate keys failing at the
   statement, which hold only in pessimistic mode.
2. The database collation is compatible with the migration:
   `SELECT default_character_set_name, default_collation_name FROM information_schema.schemata WHERE schema_name = 'somnus_wellness';`
   must answer `utf8mb4` with a collation TiDB supports (`utf8mb4_bin` is its
   default). The id and key columns set `utf8mb4_bin` themselves; the other
   columns are integers.

The service's database user needs, on `somnus_wellness.*` only:
`SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES`.
`test/integration/grants.test.ts` mirrors exactly these grants on the loopback
container, proves they are enough for the migrations, and proves the user
cannot read another schema.

```bash
pnpm --filter @somnus/wellness-service db:migrate        # up
pnpm --filter @somnus/wellness-service db:migrate:down   # down: guarded, see below
```

Those two are for a local database. A deployed database is migrated by a
one-time Cloud Run Job from the image: `node dist/migrate.js`
(`src/migrate.ts`). It migrates up only, and the image carries no down
migration. It refuses any database but `somnus_wellness` and prints migration
names and counts only. Steps: `docs/runbooks/wellness-migrate.md`.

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
