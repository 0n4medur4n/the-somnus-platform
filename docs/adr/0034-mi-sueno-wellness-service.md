# ADR 0034 — Mi Sueño: the sixth service, `somnus-wellness-service`

- Status: Accepted with changes (Orlando, 2026-12-12). Nothing here may be built until Orlando issues a numbered task.
- Date: 2026-12-12
- Phase: B1 (scope and technical ADRs)
- Decides: Addendum B §B.2 T1, D1, D12, §B.4, §B.5, §5.8; amends §2, ADR 0010 and the rule "never add or split deployables"
- Number: 0034 is provisional (0023 is taken by the Nox drafts, 0027 appears twice on the passkey branches, 0028 is the Retos draft on this branch, 0029 to 0033 are taken on `main` and open branches); renumber at merge.
- Source of truth: Addendum B (T12). Where this ADR and the Addendum disagree, the Addendum wins and this ADR is corrected.
- Related: ADR 0028 (Retos), ADR 0035 (data protection), ADR 0036 (offline and push)

## Context

Mi Sueño (Addendum B, owner Orlando) is a wellness area, not clinical, offered to everyone in any
country in es, en, ca and fr (D12). Its data (diary, habits, routines, private notes, the in-therapy
flag, push subscriptions, Retos) is health data (agent brief §7). The owner chose a separate service,
not an isolated module in `somnus-worker`, so that this data is physically separate from Morpheo, from
the worker and from every other service (§2 amendment note). §2, ADR 0010 and CLAUDE.md fix the map at
five Cloud Run services. This ADR is the amendment they wait for.

Production already has real users and real Drive content.

## Which environment serves the real domains today (checked 2026-12-12 on `origin/main`)

The environment called **`dev`**, GCP project **`the-somnus`**, serves every real domain. Evidence:

- Terraform `infrastructure/terraform/environments/dev/firebase-consolidation.tf` maps the custom
  domains `app.thesomnus.com`, `console.thesomnus.com`, `thesomnus.com` and `www.thesomnus.com` to the
  Hosting sites of the dev project (`custom_domains`, lines 239-243). `dev/terraform.tfvars.example` has
  `project_id = "the-somnus"`, `env = "dev"`.
- `.firebaserc`: `default` and `dev` are both `the-somnus`; the targets `marketing`, `app` and `admin`
  are `thesomnus-web`, `thesomnus-app` and `thesomnus-console`.
- `ci.yml` `deploy-hosting` publishes with `FIREBASE_PROJECT: the-somnus`.
- `deploy.yml` (Cloud Run): the only environment option is `dev` ("Only dev exists"), and a manual run
  with any other value exits with "only the dev environment exists".
- `scripts/check-live-headers.mjs` checks `https://app.thesomnus.com`, `console.` and the apex: the
  sites of that project.
- `environments/production` exists as Terraform code for other projects (`the-somnus-prod`,
  `the-somnus-prod-fb`, sites `the-somnus-prod*`), with no custom domain and no CI path to it. No branch
  adds one.

So the separate production environment reported on 2026-12-11 is not visible in the repository, and
`app.thesomnus.com`, the live client platform, is served by `dev`. Cloud state was not read (no
credentials used); if production exists in the cloud, it was created outside this repository.

### What "staging" is in the repository (checked 2026-12-12 on `origin/main`, read-only)

- `infrastructure/terraform/environments/staging/terraform.tfvars.example`: `project_id =
  "the-somnus-staging"` (line 5), `firebase_project_id = "the-somnus-staging-fb"` (line 8), `env =
  "staging"` (line 13), Hosting sites `the-somnus-staging`, `the-somnus-staging-app`,
  `the-somnus-staging-admin` (lines 17-19). `staging/main.tf` (lines 4-28) only calls
  `modules/environment`; `staging/versions.tf` (lines 28-30) keeps its state in its own GCS backend,
  prefix `terraform/state/staging`.
- No custom domain anywhere for staging: `modules/environment` has no custom-domain resource; the only
  custom domains are in `environments/dev/firebase-consolidation.tf` (lines 239-243). DNS lives at
  Cloudflare, outside the repository; the dev Terraform only lists the records to add (lines 233-234,
  258-260).
- `.firebaserc` has no staging alias (only `default` and `dev`, both `the-somnus`). `firebase.json` has
  no staging target.
- CI: `terraform.yml` runs `fmt` and `validate` for `[dev, staging, production]` (line 33), never `plan`
  or `apply`. `ci.yml` `deploy-hosting` publishes to `the-somnus` only (line 581). `deploy.yml` offers
  only `dev` ("Only dev exists", lines 25 and 29-30), refuses any other value (line 81) and calls the
  reusable workflow with `environment: dev` (line 224). `deploy-environment.yml` accepts `staging` as an
  input (line 20), but nothing calls it with that value.
- `internal/docs/runbooks/production-readiness.md` (lines 43-47, 2026-10-18): "staging / production not
  yet applied … the GCP projects, the GCS state buckets, and billing links do not exist yet".

**Mismatch:** the owner reports that staging also serves the real app today. The repository shows no
staging deployment path, no staging domain and no evidence that staging was ever applied; it shows `dev`
serving the real domains. Either the name "staging" refers to what the repository calls `dev`, or a
staging environment was created and wired outside the repository. This is open point 1.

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

### 2. Reached only through the edge (B.4: invoker permission for edge only)

- `roles/run.invoker` on the wellness service has **one member: the edge service account**. No
  `allUsers`, no scheduler, no other service.
- The edge calls it with an OIDC token (`packages/cloud-run-client`, audience = the wellness service
  URL). The edge only proxies: it stores nothing of Mi Sueño, logs no body, and adds no business logic.
- **The daily reminder (ADR 0036 §6)** is started by Cloud Scheduler with its own identity, which calls
  one edge route, `/internal/v1/reminders/dispatch`. The edge is public, so it verifies in code the
  Google-signed OIDC token on that route (issuer, audience = the edge URL, email = the scheduler identity)
  and refuses anything else; then it relays the call to the wellness service with its own OIDC token. The
  relay carries no person data in either direction.
- Ingress stays `INGRESS_TRAFFIC_ALL` like every backend (ADR 0008 is open; flipping it alone breaks
  the edge). Protection is IAM plus the token checks.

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
- The only code that reads across people: the aggregates module of ADR 0028 §7 (counts only, minimum
  group size 10, no identifier) and the reminder dispatch of ADR 0036 §6 (it selects whose reminder is
  due and sends a message key, nothing else).

### 5. The D1 wall

- No data flows from Mi Sueño to `morpheo-service`, the clinical engine, the report service or Nox, and
  none flows in. The wellness service has no client for any service and publishes no event, task or
  Pub/Sub message. Only the edge can invoke it.
- In the edge, the Mi Sueño module and the Morpheo module do not import each other.
- The questionnaire link in Mi Sueño (UP-10) opens Morpheo's start with no parameter, state or
  identifier from Mi Sueño (D1, D6).
- Mi Sueño stays separate from Nox. CBT-I sharing is deferred to its own branch and ADR (B.2 note on T7).
- **No AI.** Mi Sueño, Retos, tips and the diary use no language model and no AI service (Orlando,
  2026-12-12; §5.8). AI-assisted logging, if ever wanted, needs its own ADR.

### 6. Infrastructure (described only; Terraform after a numbered task, the owner reviews and applies every plan)

New resources only: a service account; the Cloud Run service (image ignored by Terraform, as the
others); `roles/run.invoker` for the edge service account only; a scheduler identity and a Cloud
Scheduler job that calls the edge relay route (ADR 0036 §6); Secret Manager access for the wellness DSN
and the VAPID keys (ADR 0036); Cloud KMS API, key ring and key in `europe-west3` with
encrypter/decrypter for the wellness service account only (ADR 0035); the wellness service URL and the
scheduler identity's email as edge environment variables. The wellness service account gets no Cloud
Storage role (ADR 0035). The `ci-run-deployer` and `ci-image-builder` identities keep their scope (main only).

### 7. CI and deploy

- `ci.yml` gains the wellness jobs: Biome, `tsc --noEmit`, Vitest with coverage (≥ 90 % on `domain/`,
  ≥ 80 % overall), integration tests against the loopback `mysql:8.4` container only, OpenAPI
  generation check, Docker build. The destructive-guard test (`ci-destructive-guard-wiring.test.ts`)
  covers the new suite.
- `deploy.yml` builds the image when the service changes and adds the service to its list; publishing is
  the owner's manual run (ADR 0030).

### 8. Nothing touches existing production data, and no real user before approval

- Everything new is new: database, user, secrets, service account, key ring. Nothing is renamed, moved,
  imported or migrated from another database.
- Existing things that change: the edge (routes, a client, the reminder relay, one step in account
  deletion, ADR 0035 §6), the consent purpose list (ADR 0035 §2), Terraform (additions plus edge variables).
- A Terraform plan that shows any change or destroy on an existing resource other than those edge
  variables is stopped and reported; it is not applied.
- **Test accounts go in the environment called staging** (Orlando, 2026-12-12), under these conditions,
  which hold whatever open point 1 finds:
  1. **Nothing is created until Orlando issues a numbered task**, and **no Terraform apply without
     Orlando**: he reviews and applies every plan.
  2. **Mi Sueño is off for everyone except the listed test accounts, decided on the server**, not only
     hidden in the interface. The list is a configuration value of opaque user ids (no email), set through
     Terraform for the edge and the wellness service. The edge answers every `/v1/mi-sueno/*` route and the
     reminder relay with 404 for any account not on the list, without calling the wellness service; the
     wellness service checks the same list again and refuses. An empty or missing list means off for all.
     The app shows no Mi Sueño entry and registers no push subscription for an account that is not listed.
  3. **Test accounts are clearly marked and deleted when testing ends.** Each uses an address reserved for
     tests and a display name that starts with a fixed test marker; Orlando keeps the register of test
     accounts outside the repository. When testing ends, each account goes through the normal account
     deletion (which erases its Mi Sueño data, ADR 0035) and its id is removed from the list.
  4. **Mi Sueño uses its own database `somnus_wellness` and its own TiDB user** (section 3), never a
     database or user of another service, in staging as everywhere.
- **No real user** until the DPIA, the consent purpose and these ADRs are approved (B.5), and until
  Orlando's numbered task opens Mi Sueño beyond the test list.

## Tests that prove each rule

Every guard marked (M) is mutation-tested: break it on purpose, show the test fails, restore it.

| # | Rule | Test |
|---|---|---|
| 1 | Only the edge can invoke the service | Terraform least-privilege check: the wellness invoker members are exactly {edge SA}. (M) add `allUsers`, the scheduler or the Morpheo SA and the check fails |
| 2 | The reminder relay accepts only the scheduler identity | Edge unit tests on `/internal/v1/reminders/dispatch`: no token, a token for another audience, another service account or an expired token → 401/403; a valid scheduler token → relayed (M: drop the email check). The relay request and response carry no person field (contract test) |
| 3 | Own database, own user, no other schema | Integration: the service's DB user cannot `SELECT` from a second schema on the loopback container (grants mirrored there). Architecture test: no DSN or table name of another database in the service code. A read-only `SHOW GRANTS` check run by the owner on the real user before the first deploy, result recorded |
| 4 | Per-person scope on every repository method | Type test: every public repository method takes `PersonScope` first, except the two named cross-person modules. Integration: person B's scope never returns person A's rows, for every repository (M: drop the `userId` filter in one method and its test fails) |
| 5 | D1 wall | dependency-cruiser: the wellness service imports no service client and no Pub/Sub or Cloud Tasks publisher; in the edge, `mi-sueno` and `morpheo` modules do not import each other (M: add one import and CI fails). E2E: the questionnaire link has no query string, fragment or state |
| 6 | No AI in Mi Sueño | dependency-cruiser: no OpenAI or other LLM client in the service or the Mi Sueño app code (M: add one). Terraform check: no AI secret mounted in the wellness service |
| 7 | Min instances 0 | The existing Terraform check over all Cloud Run services includes the new one |
| 8 | Destructive tests only on loopback | The destructive-guard test fails if the wellness suite targets a non-loopback host (M: point it at a fake remote host) |
| 9 | Nothing existing is touched | The PR that adds the Terraform shows a plan with additions only plus the edge variables; the owner reviews it before apply |
| 10 | Off for everyone except listed test accounts, on the server | Edge integration: an account not on the list gets 404 on every Mi Sueño route and the relay, and the wellness client is never called; an empty or missing list gives 404 for all (M: remove the edge check, and the wellness service still refuses; M: remove the wellness check, and the edge test still fails). Wellness integration: a request for a non-listed user id is refused. E2E: a non-listed account sees no Mi Sueño entry and no push prompt |
| 11 | Test accounts marked | Config test: the list holds only UUIDs (no email or other identifier); the deletion of a listed account erases its Mi Sueño rows (ADR 0035 test 8) |

## Conflicts with earlier decisions, and how each is closed

1. **§2 "five Cloud Run services", ADR 0010 "not more", CLAUDE.md "never add or split deployables":**
   amended by this ADR to six, for Mi Sueño only. After a numbered task, §2, the ADR 0010 header
   ("amended by ADR 0034"), CLAUDE.md and the brief are updated in the same PR. Not edited now.
2. **B.4 "invoker permission for edge only" against a scheduled reminder:** the scheduler calls an edge
   route and the edge relays; the wellness service keeps the edge as its only invoker (corrected
   2026-12-12 to match the Addendum, T12).
3. **§5.7 "notifications live in the worker" against push subscriptions being Mi Sueño health data:** the
   wellness service sends its own push (ADR 0036 §6), so subscriptions never leave `somnus_wellness`.
4. **Plan §5.8 "no LLM anywhere" against the earlier brief "AI-assisted logging stays off until residency
   and the DPA":** closed: no AI in Mi Sueño (Orlando, 2026-12-12).
5. **Brief §1 "a separate production environment is done" against the repository:** the repository shows
   `dev` serving the real domains (section above). Nothing for Mi Sueño goes there before a numbered task.

## Decided open points (Orlando, 2026-12-12)

- Environment: test accounts first, in the environment called staging, under the conditions of section 8.
  AI: option A, none. Reminder caller: option A, a dedicated scheduler identity, which calls the edge
  relay instead of the wellness service (B.4).

## Open points for Orlando

1. **What "staging" is** (the repository shows `dev`, project `the-somnus`, serving the real domains, and
   staging as unapplied Terraform for `the-somnus-staging`; the owner reports that staging also serves the
   real app). A) "Staging" is the name used for what the repository calls `dev`: the test accounts live
   there, behind the server-side list of section 8, next to real users. B) A staging environment exists
   outside the repository: it is described in Terraform and CI before any Mi Sueño resource is created in
   it. C) Staging is applied from `environments/staging` (project `the-somnus-staging`) as a separate
   environment for the tests.

## Consequences

- Six Cloud Run services. One more image, migration history, secret, service account and DB user to keep.
  Costs stay near zero at min instances 0; the reminder schedule wakes the edge and the wellness service
  on a schedule (ADR 0036).
- The edge gains a module, the reminder relay and one step in account deletion.
- A separate service keeps Mi Sueño data out of every backup, log and IAM scope of the other services,
  and makes deletion one call.
- The live project already runs one Cloud Run service outside Terraform (`nox-sse-spike`); it is not
  counted as a deployable and is not changed here.
