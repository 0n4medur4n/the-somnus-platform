# ADR 0033 — Emergency numbers by the connection's place; safety questions look different

- Status: Accepted (owner decision of 2026-12-06, at the clinical lead's request)
- Date: 2026-12-06
- Decides: §5.3 (edge-api), §5.5 (Morpheo), §13 (privacy), §20 (accessibility); ADR 0020

## Context

The safety questions S1-S4 looked like every other question, and the approved
safety texts always named Spain's numbers (`{EMERGENCIA}` = 112, `{S4_extra}` =
024). The clinical lead asked that the safety questions look different, that a
red emergency button be always at hand, and that the numbers it gives be those
of where the person is. The owner decided that the connection's IP decides the
place, and that the numbers come from each place's official sources without a
separate approval.

## Decision

1. **The place comes from the IP, in the edge, from a local database.** edge-api
   reads the client IP (Fastify `trustProxy`, the address the rate limiter
   already uses) when an interview starts and looks it up in DB-IP's free
   "IP to City Lite" database (CC BY 4.0), built into the image at build time
   (`scripts/fetch-geoip.mjs`, a stage of the Dockerfile). No external call per
   request, and no load balancer: Firebase Hosting does not pass geolocation
   headers to Cloud Run, and a Google load balancer would cost money.
2. **Codes only.** The edge sends Morpheo `X-Somnus-Place`: an ISO 3166-1 country
   ("FR"), in Spain the ISO 3166-2 community ("ES-CT") read from DB-IP's English
   name, or "--" when the IP cannot be placed (private address, unknown, no
   database). The IP is never sent, logged or stored. Morpheo stores the two
   codes with the interview (`funnel_sessions.country`, `.region`, nullable).
3. **The directory.** `clinical/emergency_contacts.json` lists, per country, the
   emergency number, other official lines (health emergencies, crisis lines) and
   for Spain the communities whose health emergency number is 061 (Ministerio de
   Sanidad, 2022). Each number has an https official source; the loader refuses
   a number without one, a label missing in a language, or a crisis line whose
   safety wording does not start with its number.
4. **The approved texts follow the place.** `{EMERGENCIA}` and `{S4_extra}` take
   the place's values for the whole interview: the final-text check accepts them
   as approved fragments. A place with no crisis line in the directory gets the
   approved variant SEG-S4-112, which names only the emergency number: no text
   promises a line that is not there. content_version 2.6.
5. **Unknown places get 112**, which answers across the European Union and on
   most mobile networks elsewhere, and the button says that the place could not
   be told. An interview started before this change has no place and keeps
   Spain's numbers, exactly as before.
6. **The red button** shows on every screen of the interview and on its result.
   It is full width on S1-S4 and on an urgent result. It opens the numbers as
   `tel:` links, says the location is estimated from the connection and the IP is
   not kept, and credits "IP Geolocation by DB-IP" (the licence's attribution).
   With a Morpheo that predates places (no `emergency` in the state) it gives 112.
7. **S1-S4 look different**: a yellow border and tint, a warning sign, "Safety
   question" and yellow question text. New theme tokens `somnus-warning` and
   `somnus-alert`, each meeting WCAG AA in the dark, light and high-contrast
   appearances.

## Consequences

- An IP estimate is right about the country nearly always and fair about the
  region; a VPN shows the VPN's place. The button is a help, not a promise: it
  never replaces the person's own emergency number, and "--" says so.
- A client can forge `X-Forwarded-For`; that only changes the numbers that same
  person sees.
- The edge image grows by about 125 MB and the edge holds the database in memory
  (about 165 MB) once the first interview of an instance starts.
- The database is refreshed with every edge image build (monthly file, previous
  month as fallback). A build fails if neither downloads.
- The privacy texts and the DPIA say it (amendment below); the legal basis is
  marked for the legal team to confirm.
- Adding a country is a data change to `emergency_contacts.json` with its
  official source; the loader's checks and `test_emergency.py` guard it.

## Amendment — 2026-12-06 (owner): the Americas, the privacy texts, memory

1. **Canada, all of Latin America and Puerto Rico** join the directory
   (directory 1.1): CA, MX, GT, SV, HN, NI, CR, PA, CU, DO, PR, HT, CO, VE, EC,
   PE, BO, CL, AR, UY, PY, BR. Sources: the country's own government, or, where
   it publishes no list, another government's travel advice (GOV.UK,
   Smartraveller). Where a country has no single number, `emergency` is the one
   its sources confirm best (an ambulance service where reliable, else the
   police), and the others are listed after it.
2. **A crisis line goes into SEG-S4 only if an official source says it is free,
   confidential and answers 24 hours**, because the approved text says so.
   Others appear on the button only, with what is known (Colombia's 106: hours
   depend on the department).
3. **Numbers may start with `*`** (Chile's *4141), in the loader and the
   contract.
4. **Privacy texts**: consent migration 0006 adds privacy policy v5 and
   health-data processing policy v4 in es/en/ca/fr (the IP read in memory, the
   codes kept with the interview, the legal basis to confirm, and "call the
   emergency number where you are" instead of "call 112"). A new health-data
   version asks signed-in people to accept it again before their next
   interview. The DPIA (`the-somnus-internal`, `docs/security/dpia.md`) records
   the flow, the legal basis, the retention and the risks.
   Production had never applied 0005 (privacy v4 / health-data v3), whose text,
   like the earlier versions, said no data goes to a third-party AI service:
   untrue since ADR 0031. 0006 replaces those sentences: OpenAI (United States)
   is named as processor of the pseudonymised free text and of the report text,
   with the transfer basis left for legal review. 0005 and 0006 are applied
   together, so 0005's text is never the current version.
5. **edge-api memory 1 GiB** (Terraform): with the database loaded the edge used
   82% of 512 MiB.
