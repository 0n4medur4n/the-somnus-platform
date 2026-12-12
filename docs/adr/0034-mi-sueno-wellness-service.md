# ADR 0034 — Mi Sueño: the sixth service, `somnus-wellness-service`

- Status: Proposed (owner approval pending; nothing here may be built until Orlando approves it and issues a numbered task)
- Date: 2026-12-12
- Phase: B1 (scope and technical ADRs)
- Decides: Addendum B §B.2 T1 and D1, §5.8; amends §2, ADR 0010 and the rule "never add or split deployables"
- Number: 0034 is provisional (0023 is taken by the Nox drafts, 0027 appears twice on the passkey branches, 0028 is the Retos draft on this branch, 0029 to 0033 are taken on `main` and open branches); renumber at merge.
- Related: ADR 0028 (Retos), ADR 0035 (data protection), ADR 0036 (offline and push)

## Context

Mi Sueño (Addendum B, owner Orlando) is a wellness area, not clinical. Its data (diary, habits,
routines, private notes, the in-therapy flag, push subscriptions, Retos) is health data (agent brief
§7). The owner chose a separate service, not an isolated module in `somnus-worker`, so that this data
is physically separate from Morpheo, from the worker and from every other service (§2 amendment note).
§2, ADR 0010 and CLAUDE.md fix the map at five Cloud Run services. This ADR is the amendment they wait for.

Production already has real users and real Drive content. Orlando states that a separate production
environment now exists (owner decision, newer than B.5); this ADR did not verify it.

## Decision

### 1. The service

- `services/somnus-wellness-service`: Node 24, NestJS 11 + Fastify 5, Drizzle + `mysql2`, nestjs-zod,
  Vitest, Biome (the pinned stack of §3.4; no new framework). Multi-stage non-root image, health and
  version endpoints, structured logs with redaction, as the NestJS template (§20 Phase 3).
- Cloud Run, `europe-west3`, **minimum instances 0**, the same scaling defaults as the other NestJS
  services. No warm-up of any kind.
- Contracts first, in `packages/api-contracts` (Zod 4); OpenAPI is generated.
- The deployable map becomes **two static frontends + six Cloud Run services**. Consent, Notification,
  Audit and Drive stay isolated modules (ADR 0010 is otherwise unchanged). No other service is added or split.

### 2. Reached only through the edge

- The only caller for person data is `somnus-edge-api`, with an OIDC token (`packages/cloud-run-client`,
  audience = the wellness service URL). `roles/run.invoker` on the service: the edge service account,
  plus the one scheduler identity of ADR 0036 §5, which may call only the reminder route. No `allUsers`.
- The service checks the verified token's service-account email per route: `/v1/**` accepts only the
  edge; `/internal/v1/reminders/dispatch` accepts only the scheduler identity. IAM alone cannot pin a
  route, so this check is in code.
- The edge only proxies: it stores nothing of Mi Sueño, logs no body, and adds no business logic.
- Ingress stays `INGRESS_TRAFFIC_ALL` like every backend (ADR 0008 is open; flipping it alone breaks
  the edge). Protection is IAM plus the route check.

### 3. Its own database

- Logical database `somnus_wellness` in the existing TiDB cluster, with its **own TiDB user** whose
  grants are `somnus_wellness.*` only (no global privilege, no other schema). The owner creates the
  database and the user by hand, as for every TiDB database today (brief §4); nobody else does.
- DSN in Secret Manager, created by the owner, referenced by a `data` source plus an IAM member for the
  wellness service account only (never imported).
- Drizzle migrations, own history, each reversible or documented as irreversible with a recovery path.
  They run as a Cloud Run Job with the secret mounted by reference, before the revision that needs them.
- No cross-service reads, joins or shared models (§7). The service calls no other service.

### 4. Per-person scope on every repository method

- Every repository method takes a branded `PersonScope` (`{ userId }`) as its first argument, and every
  query filters by it (§8). There is no `findById` without scope.
- The only code that reads across people is the aggregates module of ADR 0028 §7, which returns counts
  only, with the minimum group size of 10, and no identifier.

### 5. The D1 wall

- No data flows from Mi Sueño to `morpheo-service`, the clinical engine, the report service or Nox, and
  none flows in. The wellness service has no client for any service and publishes no event, task or
  Pub/Sub message. No other service has an invoker role on it except the edge (and the scheduler, §2).
- In the edge, the Mi Sueño module and the Morpheo module do not import each other.
- The questionnaire link in Mi Sueño opens Morpheo's start with no parameter, state or identifier from
  Mi Sueño (D1, D6).
- Mi Sueño stays separate from Nox. The only possible bridge is the CBT-I visibility exception, which is
  not designed here (ADR 0035, open point 1).

### 6. Infrastructure (described only; Terraform after approval, the owner reviews and applies every plan)

New resources only: a service account; the Cloud Run service (image ignored by Terraform, as the
others); `roles/run.invoker` for the edge service account and the scheduler identity; Secret Manager
access for the wellness DSN and the VAPID keys (ADR 0036); Cloud KMS API, key ring and key in
`europe-west3` with encrypter/decrypter for the wellness service account only (ADR 0035); the Cloud
Scheduler job of ADR 0036; the wellness service URL as an edge environment variable. The wellness
service account gets no Cloud Storage role (ADR 0035 §6). The `ci-run-deployer` and `ci-image-builder`
identities keep their scope (main only).

### 7. CI and deploy

- `ci.yml` gains the wellness jobs: Biome, `tsc --noEmit`, Vitest with coverage (≥ 90 % on `domain/`,
  ≥ 80 % overall), integration tests against the loopback `mysql:8.4` container only, OpenAPI
  generation check, Docker build. The destructive-guard test (`ci-destructive-guard-wiring.test.ts`)
  covers the new suite.
- `deploy.yml` builds the image when the service changes; publishing is the owner's manual run (ADR 0030).

### 8. Nothing touches existing production data

- Everything new is new: database, user, secrets, service account, key ring. Nothing is renamed, moved,
  imported or migrated from another database.
- Existing things that change: the edge (routes, a client, one step in account deletion, ADR 0035
  §5), the consent purpose list (ADR 0035 §2), Terraform (additions plus one edge variable).
- A Terraform plan that shows any change or destroy on an existing resource other than that edge
  variable is stopped and reported; it is not applied.
- The wellness service is created in dev first, with test accounts only. It receives no real user until
  every condition of B.5 holds in the production environment: an approved ADR, its own consent purpose,
  an updated DPIA, deletion that clears `somnus_wellness` and device data, and KMS in place.

## Tests that prove each rule

Every guard marked (M) is mutation-tested: break it on purpose, show the test fails, restore it.

| # | Rule | Test |
|---|---|---|
| 1 | Only the edge (and the scheduler on its route) can call the service | Terraform least-privilege check: the invoker members are exactly {edge SA, scheduler SA}. (M) add `allUsers` or the Morpheo SA and the check fails. Unit: a token for the scheduler SA on `/v1/**` → 403; a token for the edge on the reminder route → 403 (M: remove the route check) |
| 2 | Own database, own user, no other schema | Integration: the service's DB user cannot `SELECT` from a second schema on the loopback container (grants mirrored there). Architecture test: no DSN or table name of another database in the service code. A read-only `SHOW GRANTS` check run by the owner on the real user before the first deploy, result recorded |
| 3 | Per-person scope on every repository method | Type test: every public repository method takes `PersonScope` first. Integration: person B's scope never returns person A's rows, for every repository (M: drop the `userId` filter in one method and its test fails) |
| 4 | D1 wall | dependency-cruiser: the wellness service imports no service client and no Pub/Sub or Cloud Tasks publisher; in the edge, `mi-sueno` and `morpheo` modules do not import each other (M: add one import and CI fails). E2E: the questionnaire link has no query string, fragment or state |
| 5 | No LLM in Mi Sueño (see open point 2) | dependency-cruiser: no OpenAI or LLM client in the service or the Mi Sueño app code. Terraform check: no AI secret mounted in the wellness service |
| 6 | Min instances 0 | The existing Terraform check over all Cloud Run services includes the new one |
| 7 | Destructive tests only on loopback | The destructive-guard test fails if the wellness suite targets a non-loopback host (M: point it at a fake remote host) |
| 8 | Nothing existing is touched | The PR that adds the Terraform shows a plan with additions only plus the one edge variable; the owner reviews it before apply |

## Conflicts with earlier decisions, and how each is closed

1. **§2 "five Cloud Run services", ADR 0010 "not more", CLAUDE.md "never add or split deployables":**
   amended by this ADR to six, for Mi Sueño only. After approval, §2, the ADR 0010 header ("amended by
   ADR 0034"), CLAUDE.md and the brief are updated in the same PR. Not edited now.
2. **"Invoker permission for edge only" (brief §4, B.4) against the reminder schedule (ADR 0036):** a
   second invoker, the scheduler identity, pinned in code to one route (open point 3).
3. **§5.7 "notifications live in the worker" against push subscriptions being Mi Sueño health data:** the
   wellness service sends its own push (ADR 0036 §5), so subscriptions never leave `somnus_wellness`.
4. **Plan §5.8 "no LLM anywhere" against the brief "AI-assisted logging stays off until residency and the
   DPA":** open point 2.
5. **"Separate production environment" (B.5):** Orlando says it now exists. This ADR keeps B.5's
   condition as a gate before real users; it does not by itself allow real users.

## Open points for Orlando

1. **Production environment.** A) The wellness service goes to dev (test accounts only) and to production
   only after B.5 is met (recommended). B) It goes straight to production, behind a feature flag, with no
   person able to open it. In either case: please confirm which environment now serves the real domains.
2. **AI in Mi Sueño** (plan §5.8 says no LLM anywhere; the brief says AI-assisted logging stays off until
   residency and the DPA, which Orlando says are now in place for Morpheo). A) No AI in Mi Sueño, as §5.8
   says (recommended for B2-B7). B) AI-assisted logging later, with its own ADR, its own consent and DPIA
   change; Retos, tips and the diary never use AI in any option.
3. **Reminder caller.** A) A dedicated scheduler identity invokes the wellness service, pinned to the
   reminder route (recommended). B) Cloud Tasks with one task per person per day, same identity rule.
   C) The worker owns the schedule and calls the wellness service; rejected unless chosen, because the
   worker would become a second caller of Mi Sueño data.

## Consequences

- Six Cloud Run services. One more image, migration history, secret, service account and DB user to
  keep. Costs stay near zero at min instances 0; the reminder schedule wakes the service on a schedule
  (ADR 0036).
- The edge gains a module and one step in account deletion.
- A separate service keeps Mi Sueño data out of every backup, log and IAM scope of the other services,
  and makes deletion one call.
- The live project already runs one Cloud Run service outside Terraform (`nox-sse-spike`); it is not
  counted as a deployable and is not changed here.
