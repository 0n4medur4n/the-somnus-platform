# The Somnus Platform — Standard Rules

You are implementing The Somnus platform.

MANDATORY FIRST ACTION of every session, before any other step:
read internal/THE_SOMNUS_PLATFORM_BUILD_PLAN.md in full (the private repo
`the-somnus-internal`, cloned at `internal/`), then re-read the section(s)
named in the current prompt. The build plan is the single source of truth.
If anything in your training knowledge, a library default, or a previous
session conflicts with the build plan, the build plan wins.

Also read internal/THE_SOMNUS_AGENT_BRIEF.md (same private repo): it is the
standing context for every agent and holds the working rules.

Also read before coding: the root README, every ADR relevant to the task,
and the README of every service you will touch.

Morpheo: the embudo v0.2 (`services/morpheo-service/clinical/Morpheo_algoritmo_embudo_v02.pdf`) prevails over Algoritmos v1, the 22 safety signals, L0-L4, the CORE questions and the claims registry wherever they conflict (ADR 0020).

## Non-negotiable rules

(summarized from the build plan; the plan's full text governs)

- Deployable map: 2 static frontends on Firebase Hosting (Astro marketing,
  Vite+React SPA) + 6 Cloud Run services (edge-api, identity incl. isolated
  Consent module, morpheo, report, worker incl. isolated Notification and
  Audit modules, wellness for Mi Sueño only, ADR 0034). Never add or split
  deployables beyond these.
- Minimum instances = 0 everywhere. Never add warm-up mechanisms beyond the
  ones pre-approved in build plan §2.
- Zod 4 is the single source of truth for contracts; OpenAPI is generated,
  never hand-written. Contracts live in packages/api-contracts before
  endpoints are implemented.
- Stack is pinned in build plan §3: Node 24 LTS, pnpm 12.11.2, NestJS 11 +
  Fastify 5, Drizzle, nestjs-zod; Python 3.13, FastAPI, SQLAlchemy 2.0 sync
  - PyMySQL, Alembic, uv; WeasyPrint; Brevo; GPT-6 Luna (gpt-6-luna) via the OpenAI API
    behind the provider-abstraction module. No substitutions.
- i18n: es, en, ca, fr. Default es. No hardcoded user-facing strings.
  Missing keys fail CI.
- Never access another service's or isolated module's database, tables, or
  repositories. Isolated modules communicate only via their public interface.
- Verify package versions and peers before installing; reject
  alpha/beta/rc/canary/nightly releases.
- Preserve strict TypeScript, Biome, Ruff, mypy settings; never weaken them.
- Never log passwords, tokens, cookies, health data, or secrets.
- LLMs never score, flag, diagnose, or decide urgency; they only rephrase
  approved structured results (build plan §15).
- Do not implement functionality from future phases or checkpoints.
- Negative tests are immutable once green.
- Never claim a command passed without executing it.

## Git worktrees

(owner rule, 2026-11-03)

- Every git worktree of this repository lives in `wt/` at the repository
  root: `git worktree add wt/<short-name> <branch>`. Never create one
  anywhere else -- not `C:\wt`, not a session scratchpad, not the Desktop.
  `wt/` is gitignored and dockerignored; nothing in it is committed.
- Keep `<short-name>` short (`cpu-idle`, `nox-sse`), because `node_modules`
  paths are long on Windows. Reuse an existing worktree before creating one.
- Remove a worktree with `git worktree remove wt/<name>` when its branch is
  merged or abandoned, and say so in the session report. Removing a worktree
  keeps its branch; uncommitted changes in it are lost.
- A worktree moved from elsewhere needs `pnpm install --frozen-lockfile`
  (pnpm links are absolute paths) and, for Python services, `uv sync`.

## Session protocol

(build plan §23)

**BEFORE**: inspect repo, restate objective, list files to change, list and
justify dependencies, state boundary and security implications. Wait for
approval on architectural changes.

**AFTER**: run the full quality gate, report exact outputs, warnings, and
unmet criteria. Then STOP and wait for approval.
