# ADR 0032 — The Morpheo v2 report is written by the AI

- Status: Proposed (owner decision of 2026-12-01; the design below awaits the owner's approval before any code)
- Date: 2026-12-01
- Would supersede: decision 1 of ADR 0022 («No model writes any of it») and the
  last clause of decision 3 of ADR 0031 («the final text comes only from the
  approved templates and catalogue»)
- Decides: §15 (AI, as amended on 2026-10-16), §5.5, §5.6

## Context

Since ADR 0022 the person's v2 report is built only from approved sentences; no
model writes it. The clinical lead had asked for it that way. On 2026-12-01 the
owner decided that, after Z2, the person reads the full report written by the
AI, as §15 (amended 2026-10-16) already allows for the person's report: the
model only describes; the decision comes from Morpheo.

## Decision (proposed design)

1. **Morpheo decides, unchanged.** Level, category, orientations, rules and the
   approved sentences are computed as today. The deterministic report stays: it
   is the source the AI writes from, and the fallback.
2. **The report service writes.** When an interview finishes with a standard
   report, edge-api asks `somnus-report-service` for the narrative, through the
   provider abstraction (`infrastructure/llm/`, the configured model). Written
   once per interview and language, stored in `somnus_reporting`; the screen and
   the PDF show the same text.
3. **What the model receives.** The category, the approved orientation texts,
   the headline, the steps and the summary the person confirmed in Z1 (approved
   phrases). No identity and no free text: neither Q01 nor Z2.
4. **What stays fixed on the page.** «Lo más importante», «Pedir ayuda», the
   limits, the professional's page and any urgent message. The AI writes the
   explanation in between. An emergency is never sent to a model.
5. **Checks.** The answer must parse into a bounded schema and pass the
   forbidden-phrase scanner (forbidden phrases and every BLOQUEAR claim) and a
   check that it names no category, test or treatment absent from the input.
   Otherwise, or on any failure or timeout, the person reads today's report.
6. **Deletion.** Stored narratives are deleted with the interview (TTL) and with
   the account.

## Consequences

- The clinical lead is told before release: his signed report becomes the
  input and the fallback, not the text the person reads.
- The DPIA and the privacy texts must name OpenAI as processor of derived
  health text (as for ADR 0031); `store=False`; one audit log per generation
  with hashes only (§15).
- New contracts in `packages/api-contracts`, a reversible migration in the report
  service, and a loading state in the app. Deploy order: report, edge-api, app.
- Reverting is a flag on the report service: the deterministic report is always
  there.
