# somnus-identity-service

The reference NestJS service for the Somnus platform. This service is
the **template** that every other Cloud Run service is cloned from
(edge-api, morpheo, report, worker). It contains the common runtime:
Fastify + helmet, structured JSON logging via `@somnus/observability`,
correlation ID propagation, Zod validation, the §16 error response
shape, the `SomnusExceptionFilter`, the OpenAPI generator, and a
multi-stage non-root Dockerfile.

## Endpoints (Phase 3.1)

| Method | Path           | Description                                    |
|--------|----------------|------------------------------------------------|
| GET    | `/health/live` | Liveness probe. Always 200 if the process up.  |
| GET    | `/health/ready`| Readiness probe. 200 when ready to serve.      |
| GET    | `/version`     | Service identity (service, version, commit…). |
| GET    | `/docs`        | Swagger UI for the generated OpenAPI doc.      |

## Identity domain and API (Phase 6.2)

| Method | Path                                              | Description                                             |
|--------|----------------------------------------------------|----------------------------------------------------------|
| POST   | `/internal/v1/authorization/check`                 | The single authorization decision point (build plan §11). Internal-only, never routed by edge-api. |
| GET    | `/v1/me`                                           | The actor's user record + individual/professional profile. |
| PATCH  | `/v1/me/profile`                                   | Patch the actor's own individual profile.                |
| POST   | `/v1/organizations`                                | Create an organization; creator becomes its owner.        |
| GET    | `/v1/organizations/:organizationId`                | Read an organization by id.                               |
| PATCH  | `/v1/organizations/:organizationId`                | Update name/status. Requires an active admin/owner membership. |
| GET    | `/v1/organizations/:organizationId/members`        | List members. Requires active membership.                 |
| PATCH  | `/v1/organizations/:organizationId/members/:membershipId` | Patch a member's status. Requires an active admin/owner membership. |
| POST   | `/v1/organizations/:organizationId/invitations`    | Invite a member. Requires an active admin/owner membership. |
| POST   | `/v1/invitations/accept`                           | Accept an invitation by its single-use token.              |
| POST   | `/v1/me/professional/verification-cases`           | Open a verification case for the actor's own professional profile. |
| GET    | `/v1/me/professional/verification-cases`           | List the actor's own verification cases.                   |
| POST   | `/v1/me/access-grants`                             | Grant a professional access to the actor's own data.        |
| GET    | `/v1/me/access-grants`                             | List the actor's own active access grants.                  |
| POST   | `/v1/me/access-grants/:grantId/revoke`             | Revoke a grant the actor previously issued.                 |

`sessions` endpoints remain stubs until Phase 8 (edge-api's real Firebase
auth). Until then, every request carries the trust-boundary header
`x-somnus-actor-id` (`CurrentActorId` decorator,
`src/common/decorators/current-actor.decorator.ts`) instead of a
verified token -- safe only because this service is Cloud-Run-private
with IAM-restricted invoker access (Terraform Checkpoint 5.1); edge-api
is the only allowed caller and is responsible for verifying the real
Firebase token before setting this header.

### Authorization engine

`src/domain/authorization/authorization-policy.ts` is a pure function,
`evaluateAccess(input): AuthorizationDecision`, with zero framework or
DB dependencies (mirrors the pattern the build plan mandates for
Morpheo's future rule engine, Phase 10.1). It is the only place build
plan §11's access rules are encoded, and is unit-tested for every one
of the 14 `AUTHORIZATION_REASON_CODES` (100% line/branch coverage).
`src/domain/authorization/authorization.service.ts` is the thin,
impure shell around it: it resolves facts (actor status, role
assignments, membership, verification status, access grants) from the
Checkpoint 6.1 repositories, then hands off to the pure policy.
`POST /internal/v1/authorization/check` is the only HTTP entry point;
every other service in the platform that needs an authorization
decision is meant to call it rather than re-implementing §11 locally.

### DTOs and OpenAPI generation

Every request body is validated by a `createZodDto(...)`-derived class
(`nestjs-zod`, `src/common/dto/identity.dto.ts`) wired through a
*global* `ZodValidationPipe` (`APP_PIPE` in `app.module.ts`) rather than
per-route pipes -- a per-route/per-parameter `@UsePipes()` was tried
first and rejected because it validates every decorated parameter
(including `@CurrentActorId()`), not just `@Body()`.

**Constructor-injected classes and `@Body()` DTO classes must be
imported as real (value) imports, never `import type`.** NestJS's DI
and nestjs-zod's pipe both rely on `emitDecoratorMetadata`'s
`design:paramtypes`, which only contains a usable class reference when
the class was imported as a value; a type-only import is elided at
compile time and the metadata silently degrades to `Object`, breaking
DI resolution and (more dangerously) silently skipping request
validation. Biome's `useImportType` rule cannot know about this
runtime requirement, so every such import carries a `biome-ignore
lint/style/useImportType` comment explaining why -- this is enforced
manually, not by a lint override, so the exception stays visible and
auditable per-line rather than weakening the rule.

OpenAPI is regenerated with `pnpm --filter @somnus/identity-service
generate:openapi`, which must run through `@swc-node/register`
(`node --import @swc-node/register/esm-register scripts/generate-openapi.ts`,
already wired into the script) rather than the default `tsx`: `tsx` is
esbuild-based and does not support `emitDecoratorMetadata`, which
silently produces empty request-body schemas.

### Reference data migration

`migrations/0001_seed_platform_roles.sql` seeds the 11-role catalog
from build plan §11 with fixed, pre-generated UUIDv7 ids. This is
permanent reference data applied via a real migration (not
`scripts/seed-dev.ts`'s dev-fixture concern), and is excluded from the
test suite's `resetTables()` truncation between tests.

## Negative authorization suite (Phase 6.3, IMMUTABLE)

`test/integration/negative-authorization.immutable.test.ts` is the
platform's authorization safety net -- build plan §20 Checkpoint 6.3's
ten named scenarios, each its own test, run against the real app and a
real database:

1. org admin cannot read clinical data automatically
2. inactive professional denied
3. unverified professional denied where verification required
4. expired (inactive) membership denied
5. revoked grant denied
6. cross-organization member access denied
7. self-assignment of privileged roles denied (parametrized across
   every key in `INTERNAL_ROLE_KEYS`)
8. support staff denied health data by default
9. invitation token single-use
10. deleted/suspended user cannot create a session (tested at the
    authorization layer -- `sessions` endpoints are still stubs until
    Phase 8, so `DENIED_ACTOR_ACCOUNT_INACTIVE` is the honest,
    currently-testable proxy for the gate a real session-creation flow
    will depend on)

**This file must never be weakened, skipped, or deleted to make an
unrelated change pass.** If a source change breaks one of the ten, the
source change is wrong. If build plan §11 itself changes, the rewrite
of this file belongs in the same PR as that amendment, reviewed as a
security-relevant change. It intentionally does not share helpers with
other test files, so an edit to `http-endpoints.integration.test.ts`
can never silently change what this suite actually exercises.

Building this suite required closing a real gap discovered while
writing it: `POST /v1/organizations/:organizationId/invitations`
accepted any of the 11 role keys in `roleKey`, including internal/
platform roles (`support_agent`, `professional_verifier`,
`clinical_governance_reviewer`, `platform_admin`,
`platform_super_admin`) -- any org admin could grant themselves or an
accomplice a privileged internal role through the public invitation
endpoint. `InvitationsService.create` now rejects any `roleKey` in
`INTERNAL_ROLE_KEYS` with `403 FORBIDDEN` before creating the
invitation.

**CI protection:** `.github/workflows/ci.yml` has an `identity-service`
job that runs `pnpm --filter @somnus/identity-service test:coverage`
(the full suite, including this file, with coverage thresholds
enforced) on every push and pull request to `main`, against a per-run
**MySQL 8.4 service container** on loopback -- the same pattern the
morpheo, report, worker and app-E2E jobs use (build plan §3.9). Both
logical databases are created in that container by the "Create logical
databases" step, and `DATABASE_URL`/`CONSENT_DATABASE_URL` are literal
loopback DSNs written out in the workflow. `DB_SSL`/`CONSENT_DB_SSL`
are `"false"`: the container does not speak TLS.

**Why it is not the TiDB dev cluster any more (2026-09-19).** It used
to be, and that was a data-loss bug, not a nuance. This suite's
`globalSetup` drops **every table** in its target database, so every
push to `main` was deleting the accounts people had registered in dev,
along with any `platform_super_admin` grant on them -- the reason a
console sign-in dead-ended for a whole evening. Nothing was
misconfigured; the cluster was on the destructive host allowlist
deliberately. The fix is to remove the remote target, not to guard it
better:

- the job declares **no `environment:`**, so it cannot read the `dev`
  Environment's `TIDB_DEV_DATABASE_URL` -- that secret is no longer
  referenced anywhere in `ci.yml`;
- it sets **no `SOMNUS_DESTRUCTIVE_TEST_HOSTS`**, because
  `destructive-guard.ts` short-circuits on loopback before it reads
  one. Absent, the guard fails closed on any future non-loopback
  target;
- the `identity-service-tidb-dev` concurrency group is gone. It existed
  only because one external cluster was shared by every run; a per-run
  container is not shared.

`test/architecture/ci-destructive-guard-wiring.test.ts` asserts all
three, so a revert cannot pass review quietly. Real-TiDB coverage, if
it is ever wanted again, belongs in a `workflow_dispatch`-only job --
a separate decision, and never part of the push path.

Two lockfile/CI incidents worth knowing about if `pnpm install
--frozen-lockfile` ever starts failing in this repo again: (1) `pnpm`
resolves workspace members from the filesystem, not git tracking state
-- a committed lockfile generated against a local working tree with
uncommitted package.json changes or untracked packages will silently
include them, then fail `--frozen-lockfile` in CI where those files
don't exist. Regenerate from a clean `git worktree` of the actual
commit, never from your working directory, if this happens. (2) Any
test that publishes new reference-data rows (e.g. a new
`legal_document_versions` row) against this persistent, never-wiped-
between-CI-runs cluster must compute the next value relative to
whatever's already there (`(await repo.findLatest…()) ?? 0) + 1`), not
a hardcoded number -- a hardcoded version will collide with a
unique-constraint on the *second* CI run against the same cluster,
not the first.

## Consent module (Phase 7.1, fully isolated)

`src/modules/consent/` is the platform's first isolated module (build
plan §5.4 / ADR 0010): its own logical database (`somnus_consent`),
own migrations, own repositories, own DB connection -- identity code
reaches it only through `ConsentService`, the module's public
interface.

| Method | Path | Description |
|---|---|---|
| GET | `/v1/legal-documents/current` | Current published version of every purpose's document. Unauthenticated -- no `@CurrentActorId()` (real signup flows need to read this before an account exists). |
| POST | `/v1/consents` | Record consent for one purpose, against its current document version. |
| GET | `/v1/consents/current` | The actor's current standing for every purpose (`consented`, `current`, `withdrawn`). |
| POST | `/v1/consents/:receiptId/withdraw` | Withdraw a previously granted consent. Immediately effective. |
| POST | `/internal/v1/consents/check` | The internal check `AuthorizationService` calls to resolve `DENIED_CONSENT_WITHDRAWN`. |

### Isolation, enforced twice

1. **Data layer**: `src/modules/consent/db/` has its own
   `ConsentDbConfigSchema` (`CONSENT_DATABASE_URL`), its own connection
   pool, its own Drizzle schema and migrations folder
   (`src/modules/consent/migrations/`) -- completely separate from
   identity's `DbModule`/`migrations/`. `ConsentDbModule` is not
   `@Global()`; only `ConsentModule` imports it.
2. **Code boundary**: `.dependency-cruiser.cjs` is a whitelist by
   construction -- any file outside `src/modules/consent/` may import
   `consent.service.ts` (the public interface) or `consent.module.ts`
   (NestJS DI wiring, re-exports nothing else) and nothing else under
   that folder, no matter what new subfolders get added later.
   Verified by `test/architecture/consent-isolation.test.ts`, which
   includes a meta-test proving the rule isn't accidentally a no-op --
   dependency-cruiser's `cruise()` silently skips running the rules
   entirely unless `validate: true` is passed, a real footgun caught
   while building this (the first version of this test passed with
   zero violations even with a deliberately-planted forbidden import
   in place).

**Local dev vs. production**: dev and this repo's current CI point
`CONSENT_DATABASE_URL` at the same TiDB cluster/user as identity's,
differing only in database name -- a cost/setup simplification, not
the production shape. Build plan §8 requires `somnus_consent` to have
its own database user and password in every real environment,
provisioned independently of identity's.

### Consent purposes and version supersession

Six purposes (build plan §13, never combined into one checkbox):
`terms_acceptance`, `privacy_policy_acknowledgement`,
`health_data_processing`, `professional_sharing`, `marketing`,
`research_participation`. Seeded via
`migrations/0001_seed_consent_purposes.sql` alongside one
`legal_documents` catalog entry and one placeholder v1
`legal_document_versions` row per purpose (the real legal copy is a
separate content workstream, out of scope here).

Every receipt (`consent_receipts`) references a specific
`legal_document_versions` row. Publishing a newer version does not
retroactively withdraw existing consent -- it just stops counting as
`current` (`GET /v1/consents/current`'s `current` field per purpose).
Migration `0008_publish_approved_health_consent` publishes health-data consent
v5 in all four locales. It removes the draft notice from v4 and keeps previous
versions and receipts. The image includes Consent's migration files for the
one-time migration job.
Withdrawal (`consent_withdrawals`, a separate table, not a column) is
the only thing `authorization.service.ts`'s `DENIED_CONSENT_WITHDRAWN`
check consults: **absence of consent is never treated as withdrawn** --
a user who has never interacted with consent at all must not be newly
blocked from a path (self-access, an existing access grant) that
predates this module. That was a deliberate design constraint, not an
afterthought: it is exactly what keeps Checkpoint 6.3's immutable
negative-authorization suite green, unmodified, once this module wires
into `authorization.service.ts`.

### Events (interim: logged, not published)

`consent.receipt.recorded.v1` / `consent.receipt.withdrawn.v1` (build
plan §17 envelope, `@somnus/api-contracts`'s `makeEvent()`) are
constructed and handed to `EventPublisher`
(`src/modules/consent/events/event-publisher.ts`) at the right call
sites. No real Pub/Sub topic exists anywhere in this platform yet
(`infrastructure/terraform/modules/pubsub-topic` is scaffolded but
never instantiated by any environment) -- building a real publisher
now would be future-phase work the build plan doesn't ask for yet.
`LoggingEventPublisher` is the interim adapter: it structured-logs the
full envelope through the same redaction pipeline every other log line
in this service goes through. Swapping in a real Pub/Sub-backed
adapter later touches only this one file, never `ConsentService`.

### No caching, by design

`ConsentService` never caches: every method reads straight from the
repositories on every call. This is why withdrawal takes effect
immediately -- proven by
`test/integration/consent/consent-service.test.ts`'s "withdrawal is
immediately visible to check()" test and
`test/integration/consent-http-endpoints.integration.test.ts`'s
cross-module test (withdraw via HTTP, then immediately re-check
`/internal/v1/authorization/check` in the same test, no delay, no
retry).

## Data layer (Phase 6.1)

Drizzle ORM + `mysql2` against `somnus_identity` (build plan §3.4,
§12). All 19 identity tables, UUIDv7 primary keys everywhere,
app-generated (never DB auto-increment) via `@somnus/api-contracts`'
`UUIDv7()`. No `.references()` foreign-key constraints -- see the
comment at the top of `src/infrastructure/db/schema/index.ts` for why
(TiDB Cloud, referential integrity enforced by the repository layer).

### Tenant scoping

Build plan §8: *"Every tenant-aware repository method receives an
organization or user scope."*

```typescript
findMembership({ organizationId, membershipId });   // correct
findMembershipById(membershipId);                    // forbidden for tenant data
```

Enforced two ways (`src/infrastructure/db/tenant-scope.ts`):

1. **Compile-time**: every tenant-sensitive repository method's scope
   argument is a required, named `scope: OrgScope | UserScope`
   parameter. Omitting it is a TypeScript error at the call site.
2. **Runtime guard**: `test/architecture/tenant-scope-guard.test.ts`
   scans every file in `src/infrastructure/db/repositories/` and fails
   if any method that queries a tenant-scoped table lacks a `scope`
   parameter. Two deliberate, documented exceptions exist (invitation
   token lookup/accept -- the single-use token itself is the
   authorization mechanism there, not an org id); the test also
   asserts those exceptions haven't gone stale.

### Configuration

| Env var | Default (local dev) |
|---|---|
| `DATABASE_URL` | `mysql://root:rootpw@127.0.0.1:3306/somnus_identity` |
| `DB_POOL_SIZE` | `5` (ceiling only -- `mysql2` pools do not eagerly open connections, build plan §2) |
| `WEBAUTHN_RP_ID` | unset. The process still boots. A passkey ceremony refuses to operate until this and `WEBAUTHN_ORIGIN` are set. |
| `WEBAUTHN_ORIGIN` | unset. Production accepts only `https://console.thesomnus.com` with rpId `console.thesomnus.com`. Development and test may instead use one `http://localhost` origin, with an optional port, and rpId `localhost`. `127.0.0.1` is refused: an address cannot be a relying party id. |
| `WEBAUTHN_CHALLENGE_TTL_SECONDS` | `300` when unset. Any other value refuses to operate. |
| `WEBAUTHN_PENDING_TTL_SECONDS` | `86400` when unset. Any other value refuses to operate. |
| `WEBAUTHN_MAX_PENDING_CREDENTIALS` | `3` when unset. Any other value refuses to operate. |

Ceremony fields are rejected with audit reason `client_data` before they are decoded, when the base64url text is longer than the encoding of these byte caps: credential id 1023, user handle 64, signature 1024, clientDataJSON 2048, authenticatorData 4096, attestationObject 8192. The clientDataJSON cap is the length of the raw JSON text.

`verifyRegistrationResponse` in `@simplewebauthn/server` 14.1.0 reads `id`, `rawId`, `type`, `response.clientDataJSON` and `response.attestationObject`. It does not read `response.publicKey`, `response.authenticatorData` or `response.publicKeyAlgorithm`. The stored key is the one inside the attestation object. `userHandle: null` is treated as absent: authentication still requires a handle, and step-up does not.

Registering two devices with `kind: "first"` before either is activated leaves both pending. When the first one completes its sign-in, every other pending credential of that user is revoked. The second device has to be registered again with `kind: "additional"` and a step-up.

In a TiDB pessimistic transaction a plain `SELECT` is a snapshot read: it sees the version committed before the transaction started. `UPDATE`, `DELETE`, `INSERT` and `SELECT ... FOR UPDATE` are current reads, and TiDB does not support `LOCK IN SHARE MODE`. `createUnderPendingCap` and `completePendingSignIn` lock the user's handle row first, then read the active credentials, the pending credentials and the other pending credentials with `SELECT ... FOR UPDATE` and count those rows in code. A plain `SELECT` after the lock could miss a change another request committed while this one waited. A smoke test of these two transactions on TiDB is required before task 2.4 relies on them.

The database check on `last_used_at` proves recent use of that credential. A normal sign-in updates it too, so the check is a second barrier and not a proof that the caller performed a step-up. An `additional` registration must complete within 5 minutes of its step-up, otherwise the step-up is repeated.

### Requirements for the routes of task 2.4

The HTTP routes are not in this service. When they are added:

- `userId` comes from the session and never from the request body.
- The route applies "internal role or pending invitation" before `registrationOptions`. `kind: "first"` is only for an account whose verified email-link sign-in is under 10 minutes old.
- Rate limits are per IP. `authenticationOptions` creates a challenge row on every call and has no session, so live challenges need a cap.
- The maximum request body is 16 KB. Optional registration JSON fields such as `transports` and `clientExtensionResults` are bounded only by that limit.
- Every exception, `WebAuthnConfigError` included, is mapped to one generic response.
- Run a smoke test of `SELECT ... FOR UPDATE` on TiDB before relying on the pending cap there. The cap locks the user's handle row.
- A synced passkey whose counter stays zero cannot be clone-detected. Two sign-ins that race while the counter stays zero can fail with `counter_race`.
- When a credential is locked because of a counter regression, the person must be told by email (task 2.6).

### Migrations

```bash
# Regenerate SQL from the Drizzle schema after a schema change
pnpm --filter @somnus/identity-service db:generate

# Inspect the schema visually (drizzle-kit studio)
pnpm --filter @somnus/identity-service db:studio
```

Every migration ships with a hand-maintained `<name>.down.sql` next to
the generated `<name>.sql` (build plan §8 rollback policy: drizzle-kit
only generates "up" SQL). `src/infrastructure/db/migrate.ts` exports
`runMigrationsUp`/`runMigrationsDown`; the down path also drops
Drizzle's own `__drizzle_migrations` tracking table so a later "up" is
treated as fresh rather than silently skipped.

## Local development

```bash
# 1) Install deps (at the repo root)
pnpm install

# 2) Start the local stack (MySQL 8 + Firebase emulators)
just dev-up

# 3) Run the service in watch mode
pnpm --filter @somnus/identity-service start:dev

# 4) Smoke
curl http://localhost:8080/health/live
curl http://localhost:8080/version
```

## Quality gate

```bash
# Requires `just dev-up` running (MySQL 8 on localhost:3306)
SOMNUS_ALLOW_DESTRUCTIVE_TESTS=1 pnpm --filter @somnus/identity-service test
SOMNUS_ALLOW_DESTRUCTIVE_TESTS=1 pnpm --filter @somnus/identity-service test:coverage
```

### Why the suite refuses to run without that variable

`test/global-setup.ts` **drops every table** in its target database before
migrating. `test/destructive-guard.ts` refuses to let it, unless all three of
these hold:

1. `SOMNUS_ALLOW_DESTRUCTIVE_TESTS=1` is set. Running a test command is never on
   its own enough to destroy a database.
2. The target database is `somnus_identity` or `somnus_consent`. This catches a
   DSN aimed at the wrong logical database; it does **not** separate dev from
   production, because production uses the same names.
3. The host is loopback, **or** is named explicitly in
   `SOMNUS_DESTRUCTIVE_TEST_HOSTS`. This is the condition that actually separates
   dev from production. Against a shared dev cluster:

   ```bash
   export SOMNUS_ALLOW_DESTRUCTIVE_TESTS=1
   export SOMNUS_DESTRUCTIVE_TEST_HOSTS='<dev cluster hostname>'
   export DATABASE_URL='<dev identity DSN>' DB_SSL=true
   export CONSENT_DATABASE_URL='<dev consent DSN>' CONSENT_DB_SSL=true
   pnpm --filter @somnus/identity-service test
   ```

The guard fails closed on anything it cannot positively recognise, including an
unparseable DSN, and never puts a credential in an error message. It travels
with the code, so it holds on a laptop and in any future pipeline, not only in
the one CI job that happens to be configured correctly today.

A fourth rule sits alongside those three: **the identity and consent targets must
not be the same database.** Each is dropped in turn, and each drop is scoped by
MySQL's `DATABASE()` -- which is exactly what keeps the two apart, and which
silently stops meaning anything when both DSNs name one database. The consent
pass then deletes the identity tables the identity pass has just migrated, and
the run continues into a half-missing schema; the first symptom is a `DELETE`
against a table that no longer exists, files later, in a suite that touched
nothing related. That is not hypothetical -- it is how CI failed on 466ef37.

The allowlist cannot catch this, because `somnus_identity` and `somnus_consent`
are both allowed and an identical pair satisfies every other check. It is
reachable from a one-character mistake: CI derives the consent DSN from
identity's by literal substitution (`s#/somnus_identity#/somnus_consent#`), so
any `DATABASE_URL` whose path is not exactly `/somnus_identity` leaves the
substitution a no-op and collapses the two into one.

The flip side of a guard that fails closed is that CI depends on something
supplying the opt-in, and nothing in the TypeScript build would notice if
`ci.yml` stopped doing so: the job would simply go red, with an error about a
variable nobody had touched. `test/architecture/ci-destructive-guard-wiring.test.ts`
closes that loop. It reads `.github/workflows/ci.yml` and asserts, of every job
invoking this suite, that it sets the opt-in to exactly the string `"1"`.

Since 2026-09-19 it also asserts a stronger property, and the reason is worth
keeping: the previous version of this test could not have caught the incident
that prompted it. It checked that the remote target was *allowed*, and the
shared TiDB dev cluster was allowed -- deliberately, by a variable named
`TIDB_DEV_HOST` that someone had set correctly. Every assertion passed while
every push to `main` deleted real dev accounts. So the test no longer asks
whether a remote target is permitted; it asserts there is no remote target:

- both `DATABASE_URL` and `CONSENT_DATABASE_URL` resolve to a host in the
  guard's own `LOOPBACK_HOSTS` (imported, not retyped), and are distinct from
  each other;
- the job declares no `environment:`, so no GitHub Environment credential is
  within its reach;
- `SOMNUS_DESTRUCTIVE_TEST_HOSTS` is **absent**, not merely well-formed;
- `TIDB_DEV_DATABASE_URL` appears nowhere in the workflow at all.

That last check runs against the workflow with full-line comments stripped: the
job carries comments explaining why these names are absent, and a comment cannot
wire a credential into anything. It still imports the names from
`test/destructive-guard.ts` rather than repeating them, so renaming a constant
fails here, by name, instead of in a CI run tomorrow.

The test suite includes:

- e2e tests for `/health/live`, `/health/ready`, `/version`,
  `x-correlation-id` propagation.
- `SomnusExceptionFilter` mapping (SomnusError → §16, unhandled → INTERNAL).
- `ZodValidationPipe` unit tests.
- `SomnusLogger` redaction test (tokens, stacks, and health fields
  never appear in log output; build plan §19).
- Migration up/down/up integration test against real MySQL
  (`test/integration/migrations.integration.test.ts`).
- Repository integration tests per aggregate (users, profiles,
  organizations, memberships, invitations, roles, role assignments,
  access grants, audit) -- each asserting both the happy path and that
  scoping actually filters cross-tenant data, not just that the
  parameter is accepted.
- The tenant-scope guard (`test/architecture/tenant-scope-guard.test.ts`).
- Authorization policy unit tests, one per `reasonCode`
  (`test/unit/authorization-policy.test.ts`, 100% coverage on
  `src/domain/**`).
- `AppModule` bootstrap test (`test/integration/app-module-bootstrap.integration.test.ts`)
  -- compiles the real DI graph end-to-end so a missing/misconfigured
  provider (e.g. a constructor-injected class accidentally imported as
  `import type`) fails the suite instead of only surfacing at deploy time.
- HTTP e2e tests for every Checkpoint 6.2 endpoint
  (`test/integration/http-endpoints.integration.test.ts`), via Fastify's
  `server.inject()` against the real app + real MySQL.
- Contract tests against the generated OpenAPI document
  (`test/contract/openapi.contract.test.ts`): every route is asserted
  present with the right method and request-schema reference, and every
  request DTO's generated JSON Schema is checked to accept/reject the
  same payloads as its source-of-truth Zod schema.
- Consent module tests (`test/integration/consent/`,
  `test/integration/consent-http-endpoints.integration.test.ts`):
  repositories, `ConsentService` (record/withdraw/check, version
  supersession, the immediate-withdrawal time-sensitive case), all 5
  HTTP endpoints, and the cross-module case (withdraw via HTTP,
  authorization's `/internal/v1/authorization/check` reflects
  `DENIED_CONSENT_WITHDRAWN` on the very next call).
- The consent isolation test
  (`test/architecture/consent-isolation.test.ts`), backed by
  `dependency-cruiser` -- see the Consent module section above.

A global vitest setup (`test/global-setup.ts`) applies migrations once
before the suite runs; `fileParallelism: false` keeps the migration
up/down test from racing repository tests against the same live
database.

## OpenAPI generation

Per build plan §3.4, OpenAPI is generated from Zod, never
hand-written. To regenerate the document:

```bash
pnpm --filter @somnus/identity-service generate:openapi
# Writes schemas/openapi/identity-service.json
```

## Docker

The Dockerfile is multi-stage, runs as the non-root `somnus` user,
and uses the slim `node:24-alpine` runtime. Build:

```bash
docker build -t somnus-identity-service:dev \
  -f services/somnus-identity-service/Dockerfile .
```

## Cloning the template

To create a new service from this one (e.g. `somnus-worker`):

1. Copy the directory: `cp -R services/somnus-identity-service services/somnus-worker`
2. Replace every occurrence of `somnus-identity-service` with
   `somnus-worker` in: `package.json`, `Dockerfile`,
   `scripts/generate-openapi.ts`, `src/main.ts`, `src/app.module.ts`.
3. Replace `SERVICE_NAME` in the version controller.
4. Add the new service to `pnpm-workspace.yaml` (already covers
   `services/*`, so nothing to do there) and to the root `package.json`
   scripts if you want a top-level command.
5. Drop the new OpenAPI under `schemas/openapi/<service>.json`.

## Build plan

Implements build plan §20 Phase 3 / Checkpoint 3.1 (service shell),
Phase 6 / Checkpoint 6.1 (identity data layer), Phase 6 / Checkpoint
6.2 (identity domain and API: contracts, the authorization engine, and
every endpoint except `sessions`, stubbed until Phase 8), Phase 6 /
Checkpoint 6.3 (the immutable negative-authorization suite), and Phase
7 / Checkpoint 7.1 (the consent module, fully isolated).

## Morpheo invitations and user management

Morpheo invitations (ADR 0021): `internal/v1/admin/platform-invitations` is checked in Identity against `admin_users_invite`; lookup/accept use a verified email and Firebase identity from edge. Migration 0007 adds only `platform_invitations` (down drops that table; back up pending invitations before rollback). Prepared accounts stay suspended until required consent receipts are stored; accepting grants no professional or Nox role. `node dist/migrate.js` is the one-off identity-only migration Job entry point; the runtime image includes SQL, never database credentials. User detail now includes operational profile/contact fields, scoped role assignments and organization membership state.
