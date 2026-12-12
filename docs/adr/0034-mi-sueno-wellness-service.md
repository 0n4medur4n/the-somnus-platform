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
- **The daily reminder (ADR 0036 §5)** is started by Cloud Scheduler with its own identity, which calls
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
  group size 10, no identifier) and the reminder dispatch of ADR 0036 §5 (it selects whose reminder is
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
Scheduler job that calls the edge relay route (ADR 0036 §5); Secret Manager access for the wellness DSN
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
  deletion, ADR 0035 §5), the consent purpose list (ADR 0035 §2), Terraform (additions plus edge variables).
- A Terraform plan that shows any change or destroy on an existing resource other than those edge
  variables is stopped and reported; it is not applied.
- **Environment (decided, option A).** Test accounts first. **Nothing for Mi Sueño is created in the
  environment that serves real users** (today `dev`, project `the-somnus`, see above) until Orlando issues
  the numbered task for it. The environment for the test accounts is open point 1.
- **No real user** until the DPIA, the consent purpose and these ADRs are approved (B.5).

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

## Conflicts with earlier decisions, and how each is closed

1. **§2 "five Cloud Run services", ADR 0010 "not more", CLAUDE.md "never add or split deployables":**
   amended by this ADR to six, for Mi Sueño only. After a numbered task, §2, the ADR 0010 header
   ("amended by ADR 0034"), CLAUDE.md and the brief are updated in the same PR. Not edited now.
2. **B.4 "invoker permission for edge only" against a scheduled reminder:** the scheduler calls an edge
   route and the edge relays; the wellness service keeps the edge as its only invoker (corrected
   2026-12-12 to match the Addendum, T12).
3. **§5.7 "notifications live in the worker" against push subscriptions being Mi Sueño health data:** the
   wellness service sends its own push (ADR 0036 §5), so subscriptions never leave `somnus_wellness`.
4. **Plan §5.8 "no LLM anywhere" against the earlier brief "AI-assisted logging stays off until residency
   and the DPA":** closed: no AI in Mi Sueño (Orlando, 2026-12-12).
5. **Brief §1 "a separate production environment is done" against the repository:** the repository shows
   `dev` serving the real domains (section above). Nothing for Mi Sueño goes there before a numbered task.

## Decided open points (Orlando, 2026-12-12)

- Environment: option A, test accounts first; nothing in the environment that serves real users before a
  numbered task. AI: option A, none. Reminder caller: option A, a dedicated scheduler identity, which calls
  the edge relay instead of the wellness service (B.4).

## Open points for Orlando

1. **Where the test accounts run** (the real domains are on `dev`, project `the-somnus`). A) The staging
   environment (`environments/staging`, project `the-somnus-staging`), applied for this purpose. B) The
   separate production environment, once the real domains are moved to it; `dev` then serves no real user
   and hosts the tests. C) A new project for Mi Sueño tests only.

## Consequences

- Six Cloud Run services. One more image, migration history, secret, service account and DB user to keep.
  Costs stay near zero at min instances 0; the reminder schedule wakes the edge and the wellness service
  on a schedule (ADR 0036).
- The edge gains a module, the reminder relay and one step in account deletion.
- A separate service keeps Mi Sueño data out of every backup, log and IAM scope of the other services,
  and makes deletion one call.
- The live project already runs one Cloud Run service outside Terraform (`nox-sse-spike`); it is not
  counted as a deployable and is not changed here.
