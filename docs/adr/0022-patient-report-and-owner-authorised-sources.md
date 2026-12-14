# ADR 0022 — The one-page patient report, and sources authorised by the owner

- Status: Accepted (owner decision, 2026-10-27)
- Date: 2026-10-27
- Decides: §14 (Morpheo result), §15 (AI), Addendum B §B4 (rights)

## Context

The clinical lead approved the proposal for a patient report on 27/10/2026, and
the owner decided it reaches patients as it is, with nothing marked as a draft.
The owner also stated that The Somnus holds permission to use all the clinical
source documents it has, and asked that the rights check not block uploading them.

## Decision

1. **The report.** Morpheo builds a one-page report for the person and a second
   page for them to hand to a professional (`morpheo.funnel.informe`, artifact
   `clinical/morpheo_informe_v3.json`). Every clinical sentence is a sentence of an
   already approved template, an approved catalogue phrase or a literal v0.2
   phrase; the loader refuses to start otherwise. No model writes any of it
   (§15). An emergency is only the urgent message. `REPORT_V3_ENABLED` is on by
   default; off, the result carries no report and nothing else changes.
2. **The rights status `owner_authorised`.** A fifth status beside §B4's four: the
   owner's statement that The Somnus holds permission to use the document in
   full. It asks for no licence or holder. The four stricter statuses, their
   evidence rules and their tests are unchanged; the two independent checks
   (publish, embedding) still run and still require a declared, known status.
3. **Upload by script.** `python -m report.jobs.upload_corpus` drives the console's
   own routes (create, upload, publish and embed) for the PDFs staged in a
   bucket, then verifies each document: published, original byte-identical,
   every chunk embedded with the configured model and dimensions.

## Consequences

- The owner answers for the permission when choosing `owner_authorised`; the
  history records the script's fixed actor and the changelog says so.
- Retrieval remains explanation-only (§14b): a citation is resolved by id from the
  clinical artifact, never from these documents.
- Reverting is a flag (`REPORT_V3_ENABLED=false`) for the report, and `retire` for
  any document.

## Amendment, 2026-12-01: Z2 explains the plan before asking about it

Owner decision, 01/12/2026. Content 2.5 (rules 2.3 unchanged); report artifact 3.1.

- **The problem.** v0.2 p. 10 writes Z2 as «Explicar posible problema y siguiente
  paso. ¿Qué le facilitaría seguir este plan?». D-43 (20/10/2026) kept only the
  question and left the explanation to the result, which the person sees after
  Z2. They were asked about a plan nobody had told them.
- **The decision.** The Z2 screen shows, above the question, one or two sentences
  of the main orientation's approved template: the possible problem and the next
  step (for a possible insomnia, «Esto encaja con un posible insomnio
  persistente. Le proponemos una terapia específica para el insomnio, llamada
  TCC-I.»). The full report comes after Z2, as before.
- **How.** A table `z2` in `clinical/morpheo_informe_v3.json`, and in each
  language's overlay, names the sentence indices per template, as `accion` does
  for the headline. The loader refuses a template that does not exist; a test
  checks every index in es, ca, en and fr. Insufficient information says what is
  missing and when to consult; an emergency never reaches Z2. No rule reads Z2,
  so the result at Z2 is the one shown next. Decision 1 still holds: no model
  writes these sentences.
- **Contract.** The step carries `plan` (empty on every other step). The edge's
  schema reads a morpheo without it as an empty plan, and the app treats a
  missing field the same way, so the deploy order is the edge-api, then morpheo;
  the app may go first.
- **Terraform** now sets `REPORT_V3_ENABLED = "true"` on morpheo explicitly: off,
  Z2 would again ask with no explanation.
- The clinical lead is asked to review which sentence each orientation shows.
