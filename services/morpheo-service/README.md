# morpheo-service

The reference Python service for The Somnus platform. This service is
the **template** every other Python Cloud Run service clones from
(starting with `somnus-report-service`). It contains the common
runtime: FastAPI, structured JSON logging, correlation-ID propagation,
the §16 error response shape for unhandled exceptions, health/version
endpoints, Alembic wired against `somnus_morpheo`, and a multi-stage
non-root Dockerfile.

At this checkpoint (build plan §20 Phase 4 / Checkpoint 4.1) there is
**no assessment logic**: `domain/`, `application/`, `repositories/`,
and `schemas/` are placeholders that establish the package layout and
testing pattern Phase 10 will fill in.

## Python version note

The build plan pins Python 3.13 (§3.5). `docs/environment-baseline.md`
recorded 3.14.3 as a user-approved deviation because 3.13 wasn't
available via winget at the time. For this service we instead used
`uv python install 3.13`, which fetches a standalone CPython 3.13.14
build with no admin rights required — so `morpheo-service` runs on the
build-plan-pinned version with no deviation. `.python-version` in this
directory pins it explicitly.

## Endpoints (Phase 4.1)

| Method | Path           | Description                                    |
|--------|----------------|------------------------------------------------|
| GET    | `/health/live` | Liveness probe. Always 200 if the process is up. |
| GET    | `/health/ready`| Readiness probe. 200 when ready to serve.      |
| GET    | `/version`     | Service identity (service, version, commit, env, python). |
| GET    | `/docs`        | Swagger UI (FastAPI's built-in OpenAPI docs).  |

## Configuration

Settings are validated at startup (`src/morpheo/settings/config.py`);
invalid values fail fast with a readable message instead of booting
half-configured. The env-var names mirror `packages/config`'s Zod
schema so the same vocabulary works across the NestJS and Python
fleets:

| Env var         | Default (local dev)                                         |
|-----------------|---------------------------------------------------------------|
| `SERVICE_NAME`  | `morpheo-service`                                              |
| `SERVICE_VERSION` | `0.0.0`                                                      |
| `SERVICE_COMMIT`  | `local`                                                      |
| `ENV`           | `development`                                                  |
| `PORT`          | `8080`                                                          |
| `LOG_LEVEL`     | `info`                                                          |
| `LOG_FORMAT`    | `json`                                                          |
| `DATABASE_URL`  | `mysql+pymysql://root:rootpw@127.0.0.1:3306/somnus_morpheo`     |
| `FUNNEL_V2_ENABLED` | `false` -- Morpheo v2.0, the embudo v0.2 engine (ADR 0020)   |
| `FUNNEL_LOCALES` | `es` -- languages an interview may be held in (`es,ca,en,fr` in production; ADR 0020, amendment of 21/11/2026). Overlays in `clinical/i18n/`, all checked at startup |
| `INSTRUMENTS_ENABLED` | `true` -- ISI, Epworth, STOP-Bang (D-34), see below        |
| `INSTRUMENTS_SOURCE_DIR` | unset -- `clinical/instruments/`; overridable for tests  |
| `AI_EXTRACTION_ENABLED` | `true` -- the AI of v0.2 p. 14, see below; needs a key. **Always on in production, in every language, with `OPENAI_API_KEY` mounted (ADR 0031, owner decision 2026-11-25)** |
| `OPENAI_API_KEY` | empty -- no key, no model calls (every question is asked)     |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` (US); EU: `https://eu.api.openai.com/v1` |
| `AI_EXTRACTION_MODEL` | `gpt-6-luna`                                             |
| `AI_EXTRACTION_REASONING_EFFORT` / `AI_EXTRACTION_TEMPERATURE` | `none` / `0.0` |
| `AI_TIMEOUT_SECONDS` | `8` -- then the interview goes on without the model      |
| `PATIENT_DATA_ALLOWED` | `false` -- `true` refuses to start unless the EU endpoint |
| `AI_FIXTURE_FILE` | unset -- recorded outputs instead of OpenAI (dev/test only) |
| `KIDS_V06_ENABLED` | Defaults to `true` in `production` and `false` elsewhere. Overrides the protocol for new Kids interviews. |

### Morpheo Kids v0.6

The Kids API selects one question at a time from the stages and predicates in
`clinical/Morpheo_Kids_v06.json`. The app uses the choices, answer states and
structured fields served for that question. Sessions carry the content version
and configuration hash. The v0.4, v0.6 draft, v0.6.0 and v0.6.1 artifacts continue
to serve sessions pinned to those versions. The protocol places `sex` after
`age` in its entry stage. The interview reuses `childSex` when provided at
creation and otherwise serves the question. A known answer, an unknown answer
or a refusal all resolve the question. It has no role in routing or scoring.
`respondent` works the same way: the app asks who answers on its start screen,
next to the sex, and sends it at creation, so the interview does not ask it
again. Only an authorised adult is accepted (mother, father, guardian or
another authorised adult).

Back (`/back`) drops the most recent answer, and each further back drops the
one before it. Age, guardian, sex and who answers are not dropped. When nothing
is left to drop, back serves the current question again, and the app returns
to its start screen, where those answers can be changed.

In v0.6.2, the routine protection questions follow the sleep interview and
precede the diary and closing steps. Risk reported in free text or in a
structured answer brings the relevant check forward. The term screen can
prompt a check even when the model is unavailable. The caregiver's answers
and the existing rules determine whether the interview stops.

Accepting the diary creates one task for the interview. The diary groups sleep
by the local wake date and reports coverage per metric using the observations
available. Its writes are independent of the questionnaire revision.
On Windows the service uses the pinned Python `tzdata` package for the IANA
time zone database. Linux uses the database included in the Docker image.

Run the attached simulator from the service directory with
`uv run python clinical/Morpheo_Kids_v06_pruebas.py`. Run the service
integration tests with `uv run pytest tests/integration/test_kids_v06.py`
against a disposable MySQL database. The test fixture applies the Morpheo
migrations.

`uv run python -X utf8 -m morpheo.kids.vignettes` replays the protocol's flow
tests and the draft Kids cases in `clinical/kids/vignettes_kids_borrador.json`
(pending Jesús's review) through the real service on SQLite. It reports blank
screens, repeated questions, story items asked again, safety asked too early or
missed after a clear alert, back that does not walk back, and each case's
expected outcomes. `--case K-22` runs one case; `--report <file>` writes a
Markdown report. `tests/unit/kids/test_intake_back.py` fails if any case shows
a blank, a repeat, a story item asked again, a back fault or an error.
At startup, Morpheo verifies the version and approval state of the
active v0.6 artifact. Kids uses the configured Morpheo model to propose facts
from free text for caregiver confirmation and to phrase the report from the
protocol's approved lines. Urgent instructions are shown verbatim.

### Validated instruments (ISI, Epworth, STOP-Bang)

`src/morpheo/instruments/` loads and scores them. Each is a versioned clinical
artifact in `clinical/instruments/`: the official validated Spanish text as
delivered with the licence (`<CODE>.official.txt`) and its structured
transcription (`<CODE>.json`: items, options, scoring, cut-offs, version,
licence source, the official text's SHA-256). At startup the loader checks the
SHA-256 and that every instruction, item, option and band label is word for
word in the official text; a file that fails stops the service. An instrument
whose file has not arrived is pending: the interview skips it and the team
panel says so. A score is a fact for the clinician; it never feeds the v0.2
rules. Format and placement: `clinical/instruments/README.md`.

### The AI (v0.2 p. 14: extraction and risk screen)

After the narrative (Q01) and every other free text (Q02, Q04's note, Q06,
Q10, Q14; Z2 is only screened), `src/morpheo/ai/` sends the text to the model
and the engine (`src/morpheo/funnel/extraction.py`, `ai_steps.py`) decides what
happens with the answer:

- **Extraction.** Candidate answers for Q01-Q18 and the branch questions, each
  with the person's exact words; Q14 broken down as p. 4 says (molestias,
  enfermedades, tratamientos, sustancias, ayudas probadas, and the flags the
  catalogue reads: bipolaridad, epilepsia, embarazo, opioides, sustancias,
  medicación). Strict JSON schema; anything out of schema, not among the
  question's options, or whose words are not literally in the text is
  discarded. Nothing inferred; a missing item is never "No", and the AI never
  proposes "ninguna" or an empty list.
- **Confirmation.** «Por lo que nos ha contado, entendemos: … ¿Es correcto?»
  right after the text: each item kept, corrected (with the question's own
  form) or removed. Only kept or corrected items reach the engine
  (`extraction.expand`); a removed one is asked in its turn. Z1 still shows
  everything.
- **Risk.** The classifier's "si" asks that safety question at that moment
  (the same key as the term list, so never twice); a failed call or a
  "dudoso" asks S1, S4 and S2 (if not yet asked) once per interview (DEFAULT).
  The AI adds questions, never alerts: only the person's answer raises one.
- **Final text.** Still templates and the catalogue only;
  `funnel/verify.py` refuses any paragraph with words from anywhere else.

### Z2: the plan before its question

v0.2 p. 10 says «Explicar posible problema y siguiente paso. ¿Qué le facilitaría
seguir este plan?». The Z2 step carries `plan`: one or two sentences, the possible
problem and the next step, taken from the approved text of the main orientation
by the `z2` table of `clinical/morpheo_informe_v3.json` (and of each language's
overlay). No new words: the result shows the same sentences a screen later. No
rule reads Z2, so the result at Z2 is the one the person then sees. `plan` is
empty on every other step, in an emergency (which never reaches Z2), and when
`REPORT_V3_ENABLED` is off. Owner decision, 01/12/2026; it corrects D-43.

Deploy order: the edge-api first (its contract reads a morpheo without `plan`
as an empty plan), then morpheo. A morpheo sending `plan` to an older edge is
refused by the edge's strict schema. The app reads a missing `plan` as empty,
so it can go live first (it does, on merge). ADR 0022, amendment of 01/12/2026.
- **Privacy and audit.** Names, places, centres, dates, phones, emails and
  DNI/NIE are pseudonymised locally (rules + spaCy `es_core_news_md`) and
  restored afterwards; `store=False`; one `ai.call` log event per call with
  hashes and counts only.
- **Resilience.** No key, flag off, timeout or any provider error: the
  interview never blocks and asks every question.

Tests never call a model: they replay `tests/fixtures/ai/recordings_v2.json`.

### Morpheo Kids

`src/morpheo/kids/` is the paediatric funnel (protocol v0.4). It does not change
the adult engine. An age under 18 at the first question starts it: under 30
months the adapted BISQ path, from 30 months to 17 years the adapted BEARS path.
The model only proposes readings of free text, kept after the guardian confirms
them, and may rephrase the approved closing lines. It never sets urgency.
Historical v0.4 results retain `pending_pediatric_review`. `KIDS_FUNNEL_ENABLED=false`
refuses to open a session. Anonymous sessions share the 30-day deletion.

```bash
uv run python -m morpheo.ai.record --stand-in   # recordings from the gold labels (no model)
uv run python -m morpheo.ai.record              # real outputs: needs OPENAI_API_KEY (synthetic texts only)
uv run python -m morpheo.ai.quality             # precision/recall per field against the gold labels
uv run python -m morpheo.ai.narrative           # the 12 vignettes in narrative mode vs the full run
```

### Emergency numbers by place (ADR 0033)

The interview's state carries `emergency`: the phone numbers for the red button,
from `clinical/emergency_contacts.json` (official sources only; the loader
refuses a number without an https source or a label in each language). The
place is the `X-Somnus-Place` header the edge sends when an interview starts
(codes only, never an IP), stored in `funnel_sessions.country` / `.region`.
The approved texts' `{EMERGENCIA}` and `{S4_extra}` take that place's numbers;
where there is no crisis line, S4 uses SEG-S4-112 and names only the emergency
number. Unknown place (`--`): 112. No header, or an interview from before the
migration `b4d2f6a8c1e3`: Spain's numbers, as before. Deploy order: edge first
(it sends a header an older Morpheo ignores), migration, then Morpheo.

## Local development

```bash
# 1) Start the local stack (MySQL 8 + Firebase emulators) from the repo root
just dev-up

# 2) Install deps (uv manages its own virtualenv under .venv)
cd services/morpheo-service
uv sync

# 3) Run the service in watch mode
uv run uvicorn morpheo.main:app --reload --port 8080

# 4) Smoke
curl http://localhost:8080/health/live
curl http://localhost:8080/version
```

## Quality gate

```bash
uv run ruff format --check .
uv run ruff check .
uv run mypy src
uv run pytest
```

The test suite includes:

- integration tests for `/health/live`, `/health/ready`, `/version`,
  and `x-correlation-id` propagation (generated, echoed, replaced when
  malformed).
- an integration test proving unhandled exceptions never leak a stack
  trace or exception text to the client in `production`, while still
  surfacing detail in non-production environments (both map to the
  §16 error shape).
- a settings validation-failure test (invalid port, env, log level,
  log format, empty service name all rejected).
- a placeholder pure-function test establishing the `domain/` testing
  pattern that Phase 10's rule engine will follow.

## Migrations (Alembic → `somnus_morpheo`)

```bash
# Apply all migrations locally (requires `just dev-up` running)
uv run alembic upgrade head

# Roll back
uv run alembic downgrade base

# Create a new revision
uv run alembic revision -m "add assessment_definitions"
```

The initial revision is intentionally empty — it only proves the
Alembic + SQLAlchemy (sync) + PyMySQL wiring works end-to-end. Real
tables land in Phase 10.2 per build plan §14. Every migration must be
reversible, or explicitly documented as irreversible with a stated
recovery path (build plan §8).

## Case records (ADR 0024)

Every v2 interview has a case (`funnel_cases`), with a random code the person
sees with their result and in the PDF (`SOM-XXXX-XXXX`). Each closure freezes
what was asked, answered and shown (`funnel_case_records`); answers taken back
are kept as they read (`funnel_case_changes`); every console opening is recorded
with who and why (`funnel_case_accesses`). Deleting an interview (30-day TTL,
account erasure) keeps its case and only clears `session_id`.

| Method | Path | Called by |
|--------|------|-----------|
| POST | `/internal/v1/funnel/cases/stats` | edge, `admin_statistics_read`: counts only |
| POST | `/internal/v1/funnel/cases/open` | edge, `admin_morpheo_case_read`: needs `X-Somnus-Actor-Id`, a category and a justification; the access is written first |
| POST | `/internal/v1/maintenance/funnel-cases/backfill` | once after the migration: a case for every older interview (`reconstructed`) |
| POST | `/internal/v1/maintenance/funnel-cases/delete` | the worker's daily `cleanup-funnel-cases` job: cases started more than 24 months ago (ADR 0024) |

## Docker

Multi-stage, runs as the non-root `somnus` user, `python:3.13-slim`
runtime, dependencies installed non-editable via `uv sync --no-editable`
so the runtime stage only needs the resulting `.venv`. Build:

```bash
docker build -t morpheo-service:dev -f services/morpheo-service/Dockerfile .
```

## Cloning the template

To create a new Python service from this one (e.g.
`somnus-report-service`):

1. Copy the directory: `cp -R services/morpheo-service services/somnus-report-service`
2. Update `pyproject.toml`: `name`, `description`.
3. Rename the package: `src/morpheo` → `src/<new_package>`, and update
   every import (`api/`, `main.py`, `migrations/env.py`).
4. Update `SERVICE_NAME` in `src/<new_package>/settings/config.py`'s
   default and in the Dockerfile's `ENV SERVICE_NAME=...`.
5. Point `DATABASE_URL`'s default at the new service's logical database
   (build plan §3.9) and re-run `alembic init` if starting migrations
   fresh, or keep the empty-migration pattern.
6. Regenerate `uv.lock`: `uv lock`.

## Contenido clínico pendiente

Elementos señalados por el responsable clínico que **no** se implementan aún
porque dependen de contenido/decisiones nuevas, no de código. No tocar las
reglas afectadas hasta recibir el contenido aprobado:

- **SAFE-004 — criterios de escalado a L0.** Los casos graves de crisis
  nocturna o déficit neurológico (crisis > 5 min, crisis repetidas sin
  recuperación, lesión, o dificultad respiratoria durante el episodio)
  deberían escalar a L0, pero **no existe todavía una señal para ello**.
  Bloqueado a la espera de nuevas señales del responsable clínico; no inventar
  señales ni cambiar el nivel de SAFE-004.
- **SAFE-002 — vía de escalado humana.** La regla ya es L0 / prioridad 1000 /
  parada; lo pendiente es una **vía real de escalado a una persona** detrás del
  mensaje. Es una decisión de producto/operaciones, no un cambio de regla.

Ambos puntos están registrados en `clinical/CHANGELOG.md` (content_version 1.1).

## Build plan

Implements build plan §20 Phase 4 / Checkpoint 4.1.
