# Architecture Decision Records

This directory contains the Architecture Decision Records (ADRs) for
The Somnus platform. Each ADR captures one significant decision in one
page, with a status, a date, the build-plan section it implements, and
the consequences.

## Index

| # | Title | Status | Build-plan section |
|---|-------|--------|--------------------|
| 0001 | One Cloud Run service per bounded context | Accepted | §2, §5 |
| 0002 | Monorepo with independent deployments | Accepted | §2, §6 |
| 0003 | Each service and isolated module owns its data | Accepted | §7, §8, §9 |
| 0004 | NestJS 11 + Fastify 5 for transactional services | Accepted | §3.4 |
| 0005 | Python 3.x + FastAPI for Morpheo, data, and controlled AI | Accepted | §3.5, §3.6 |
| 0006 | Firebase authenticates, The Somnus authorizes | Accepted | §10, §11 |
| 0007 | Morpheo is independent from identity and the worker | Accepted | §5.5, §14, §15 |
| 0008 | Internal services are private, edge API is the only public surface | Accepted | §2, §5.3, §21 |
| 0009 | Static frontends on Firebase Hosting (Astro marketing, Vite+React SPA) | Accepted | §3.1, §3.2, §5.1, §5.2 |
| 0010 | Five-service map with isolated modules, not more | Accepted | §2, §5.4, §5.7 |
| 0011 | Pinned technical decisions | Accepted | §3, §18, §2 |
| 0012 | Four-locale i18n from day one (es, en, ca, fr) | Accepted | §3.3, §22 |
| 0016 | Same-site API front door through Firebase Hosting | Superseded by ADR 0017 | §10, §21 |
| 0017 | One GCP project per environment; the API same-origin with each SPA | Accepted | §2, §5.1, §5.2, §10 |
| 0018 | Profile photos: a private bucket behind edge-api | Accepted | §9, §13, §21 |
| 0019 | The staff Drive: end-to-end encrypted, in the worker | Accepted | §2, §3.9, §5.7, Addendum A §A2.2 |
| 0020 | The embudo v0.2 is the Morpheo flow that prevails (amended 2026-11-21: es/ca/en/fr, the sex, R4/R6; 2026-11-24: follow-up outputs) | Accepted | §3.3, §14, §14a, §15 |

| 0021 | Morpheo invitations and administrative user detail | Accepted | Addendum A, 15.2 |
| 0022 | The one-page patient report, and sources authorised by the owner (amended 2026-12-01: Z2 explains the plan) | Accepted | §14, §15, Addendum B §B4 |
| 0024 | A case record for every Morpheo interview | Accepted | §13, §14, Addendum A §A2.2–§A2.4 |
| 0025 | Account deletion leaves no sign-in data behind; no third-party AI reads patient text (decision 3 superseded by ADR 0031) | Accepted | §13, §15 |
| 0026 | Dictation of Morpheo free-text answers through AssemblyAI (EU) | Accepted | §14, ADR 0019, ADR 0025 |
| 0027 | Passkeys for the admin console | Accepted | §10, §11, §21 |
| 0028 | Mi Sueño: scope and Retos (goals and badges); only the Retos section is written (number provisional; condition: Retos and badge texts get a regulatory review before B5b ships) | Accepted (condition: Retos and badge texts reviewed before B5b) | Addendum B, §B.9 |
| 0030 | CI deploys Cloud Run revisions; Terraform does not | Accepted | Checkpoint 13.3, §21 |
| 0031 | Morpheo's AI is always on, in every language (supersedes decision 3 of ADR 0025) | Accepted | §15, ADR 0020, ADR 0025 |
| 0032 | The Morpheo v2 report is written by the AI (would supersede decision 1 of ADR 0022) | Proposed | §5.5, §5.6, §15 |
| 0033 | Emergency numbers by the connection's place (IP, local DB-IP database); safety questions S1-S4 look different | Accepted | §5.3, §5.5, §13, §20, ADR 0020 |
| 0034 | Mi Sueño: the sixth service, `somnus-wellness-service` (number provisional; amends §2 and ADR 0010; nothing built before a numbered task) | Accepted | §2, §5.8, Addendum B §B.2 T1, D1, D12, §B.4, §B.5 |
| 0035 | Mi Sueño: notes encryption, consent, age control, DPIA, help access by place, export and account deletion (number provisional; nothing built before a numbered task) | Accepted | Addendum B §B.2 T3, T7, T8, T11, D12, §B.3, §B.5 |
| 0036 | Mi Sueño: offline base, receive order, device encryption and web push (number provisional; nothing built before a numbered task) | Accepted | Addendum B §B.2 T4, T5, T9, §B.4, §B.8 |

## Convention

- File name: `NNNN-kebab-case-title.md`.
- One page maximum.
- Status values: `Proposed`, `Accepted`, `Superseded by ADR NNNN`.
- A new decision that contradicts an Accepted ADR must either
  supersede it (preserve history) or live alongside it as a
  `Proposed` ADR with rationale.

## Cross-references

- Build plan and prompt sequence: private repository `the-somnus-internal`
  (see [`../build-progress.md`](../build-progress.md#private-repositories))
- Environment deviations: [`../environment-baseline.md`](../environment-baseline.md)
