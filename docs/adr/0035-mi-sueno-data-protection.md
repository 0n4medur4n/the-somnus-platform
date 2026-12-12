# ADR 0035 — Mi Sueño: notes encryption, consent, DPIA, help access, export and account deletion

- Status: Accepted with changes (Orlando, 2026-12-12). Nothing here may be built until Orlando issues a numbered task.
- Date: 2026-12-12
- Phase: B1 (scope and technical ADRs)
- Decides: Addendum B §B.2 T3, T7, T8, T11, D5, D7 (the flag), D12, §B.3 (private notes), §B.5, UP-11, UP-12
- Number: 0035 is provisional; renumber at merge (see ADR 0034 for the numbers taken).
- Source of truth: Addendum B (T12). Where this ADR and the Addendum disagree, the Addendum wins and this ADR is corrected.
- Related: ADR 0025 (deletion leaves no trace), ADR 0028 (Retos), ADR 0033 (numbers by place), ADR 0034 (service), ADR 0036 (offline and push)

## Context

Mi Sueño data is health data (brief §7). T3 asks the service to encrypt notes with Cloud KMS. T8 asks
for an own consent purpose, a DPIA update and an account deletion that clears the service and the
device. ADR 0025 says deletion leaves no trace. TiDB already has automatic backups (daily snapshots with
point-in-time recovery, configured by hand in TiDB Cloud), and Terraform keeps database dumps in the
`db-exports` bucket for 90 days plus a 30-day soft delete; the other buckets have a 30-day soft delete
(the "trash"). Mi Sueño is offered to everyone in any country (D12), so its help access shows numbers by
place (T11). T7: only the person sees their data.

## Decision

### 1. Private notes: envelope encryption with Cloud KMS

- Key ring `somnus-wellness` in `europe-west3`, one symmetric key `notes-kek` (purpose ENCRYPT_DECRYPT,
  software protection level), automatic rotation every 90 days. Only the wellness service account has
  `cloudkms.cryptoKeyEncrypterDecrypter` on it; nobody has it at project level.
- One data key per person (AES-256-GCM), generated in the service, wrapped with `notes-kek` and stored
  wrapped in `note_keys` (person, wrapped key, key version). The plain data key lives only in memory for
  one request and is never logged, cached across requests or returned.
- Each note: ciphertext, a random 96-bit nonce and the tag; the authenticated data binds the person and
  the note id, so a ciphertext moved to another row or person fails to decrypt.
- Old key versions stay enabled for decryption. A key version is never destroyed while any data key
  wrapped by it exists. Rewrapping after rotation is a later job, not B2.
- Notes never reach logs, analytics, push text, text-to-speech, error reports or any AI (B.3). They are
  never analysed: no scanner, no risk-word check (D5; Morpheo's risk-word exception does not apply).
- Device copies of notes are encrypted on the device (ADR 0036 §3).

### 2. Consent: its own purpose

- A new purpose in the Consent module, proposed key `wellness_data_processing`, with its own legal text
  and versions (es, en, ca, fr). It is separate from `health_data_processing` (Morpheo) and is never a
  shared checkbox (§13). The legal text is drafted by legal and approved by Orlando; not drafted here.
- The edge checks this purpose (`/internal/v1/consents/check`) on every Mi Sueño request and refuses
  without it. Withdrawal fails the next request at once (the existing time-sensitive rule of §20 Phase 7).
- **Withdrawal deletes all Mi Sueño data** (service and device), as account deletion does (section 5),
  after the person confirms (decided, option A). The account itself stays.
- Adding the purpose is an insert-only migration in `somnus_consent` (production has real receipts). It
  adds rows and changes none; its down step removes the purpose only if no receipt references it. The
  owner runs it, after a dry run against a restored copy, never against the live cluster first.

### 3. The in-therapy flag

- Stored as yes or no only (B.5), plus a version number used to order concurrent changes (ADR 0036 §4).
  Its table has **no date or time column**, no `created_at` or `updated_at`, and no history.
- Only the person sets or clears it, from one explicit control (at sign-up, UP-01, and in settings,
  UP-11). Nothing infers it: not the diary, not how few days were logged, not any rule.
- It pauses TIP-Q01, TIP-H01 and all Retos (D7, ADR 0028 §6). It is never counted or measured (ADR 0028 §7).
- Changes travel inside the single sync endpoint (ADR 0036 §2), so no URL or request log names the change.

### 4. Export (UP-11: one step)

- `GET /v1/mi-sueno/export` (through the edge, rate-limited): one machine-readable JSON file, streamed to
  the person's browser, with every Mi Sueño row of that person: diary entries, naps, habit definitions
  and logs, routines, notes decrypted, the in-therapy flag, settings (reminders, day/night cut-off),
  push subscriptions (the endpoint only, not its keys), devices, Apolo reading positions (UP-08, phase
  B7), `reto_instances`, `reto_days` and `reto_badges`.
- The file is never written to a bucket. The app says the file is not encrypted once downloaded.

### 5. Full account deletion (UP-11: one step)

- **Service.** The wellness service erases every row of the person in one transaction, in every table
  (including `note_keys`, so the wrapped data keys go with the notes; `reto_instances`, `reto_days`,
  `reto_badges`; push subscriptions; devices; Apolo reading positions; idempotency records; the receive
  counter of ADR 0036). A second call is a no-op. Nothing is kept: no tombstone, no event, no audit row
  from the wellness service.
- **Order.** The edge's `deleteAccount` calls the wellness erase after the existing Morpheo, report,
  Drive and notification steps and before the identity account, so a failure leaves the person able to
  try again (ADR 0025 decision 1).
- **Device.** The device that asked wipes Mi Sueño local data (IndexedDB database and its key) after the
  edge confirms. **Other devices (decided, option A):** each device keeps a random device secret
  registered with the service; when a device gets a 401, it asks an anonymous status route (through the
  edge, rate-limited) whether that device still exists, and wipes its Mi Sueño data if not. The route
  answers only "known" or "unknown" and reveals nothing else.
- **KMS.** The key ring and key are not per person and are never destroyed by an account deletion; the
  person's wrapped data key is erased with the account.

### 6. Backups and the trash: an explicit exception to ADR 0025

ADR 0025 says deletion leaves no trace. **For Mi Sueño, retention in backups and in the 30-day trash is
an explicit exception to it** (B.5):

- Deletion is immediate in the live database. Copies of `somnus_wellness` in TiDB's automatic backups
  stay until each backup leaves its retention window. Copies inside database dumps in `db-exports` stay
  until the dump is deleted (90 days) and then for the 30 days of that bucket's soft delete (the trash).
  Mi Sueño writes no other personal data to any bucket (the export is streamed, Apolo holds no personal
  data); the wellness service account has no Cloud Storage role.
- Backups are not used for processing. **After any restore of `somnus_wellness`, deletions are applied
  again before it goes back into service (decided, option A):** an operator Job, run by the owner, reads
  the retained `identity.account.erased` records written after the backup point (identifiers only,
  kept in identity's own audit table, read through identity's interface) and calls the wellness erase for
  each person. No service reads another's database.
- **What the DPIA must say:** that this exception exists; the data concerned (all Mi Sueño data,
  including KMS-encrypted notes and their wrapped keys); the maximum time it can remain (TiDB's retention
  window, and 90 + 30 days for dumps); that backups are not used for processing; that deletions are
  re-applied on restore; and who can reach backups.
- **What the text shown to the person must say** (when they delete their account or withdraw consent, and
  in the privacy texts): their Mi Sueño data is deleted from the live service at once; copies in security
  backups are deleted automatically when each backup expires, at most N days later; until then they are
  used for nothing; and if a backup is ever restored, the deletion is applied again. N is not known yet
  (open point 1). The wording is drafted by legal and approved by Orlando; it is not drafted here.

### 7. Help access by place (T11, UP-12)

- A fixed help access is shown on every notes screen and in the Mi Sueño menu. It is the only safeguard.
  Nothing in Mi Sueño says or implies that notes are read, watched or monitored.
- **It shows emergency and helpline numbers by place, never one country's numbers for everybody.** Each
  number is verified by Orlando. A place with no verified number shows a generic directory (open point 3).
  No number is shown by default for an unknown place.
- **The help data ships inside the app, versioned, and works offline.** It is a Mi Sueño file in
  `docs/product/mi-sueno/help/`, validated by Zod: per place, the numbers, each with an https official
  source, `verifiedBy: Orlando` and the verification date, and the labels in es, en, ca and fr. An entry
  without Orlando's verification is never shown. CI builds it into the app bundle; the help screen and its
  `tel:` links make no network call.
- **The numbers come from ADR 0033's directory where it covers the place.** That directory
  (`services/morpheo-service/clinical/emergency_contacts.json`, in the private clinical submodule) covers,
  according to ADR 0033, Spain (by community) and, since its 2026-12-06 amendment, Canada, Latin America
  and Puerto Rico; the full list could not be read for this ADR. Mi Sueño copies those entries into its
  own file after Orlando verifies each one, and a CI check (in the job that already fetches the clinical
  submodule) fails when a place listed in both files has different numbers, so a change in one is reviewed
  in the other. Mi Sueño never reads Morpheo's file at run time (D1). Places that ADR 0033 does not cover
  stay open (open point 2); no number is invented.
- **The place** is taken as in ADR 0033: the edge reads the connection's IP in memory, looks it up in its
  local DB-IP database and returns only a place code to the app; the IP is never sent, logged or stored,
  and the wellness service never receives the place. The app keeps the last place code on the device
  (outside the encrypted store, so help never depends on decryption) and uses it offline. The person can
  also choose the place by hand on the help screen. The privacy texts and the DPIA name this use of the IP.

### 8. DPIA scope (update before any real user, B.5)

The DPIA gains a Mi Sueño section with: diary, naps, habits, routines, settings (reminder time and
day/night cut-off reveal a routine), private notes (KMS), the in-therapy flag (**health data**), **push
subscriptions** (personal data: the endpoint identifies one browser installation), device ids and
device secrets, Apolo reading positions, idempotency records, Retos tables, the aggregates of ADR 0028
§7, and the place code read from the IP for the help access. Legal basis: explicit consent
(Art. 9(2)(a) GDPR). Processors and recipients: Google Cloud (Cloud Run, KMS, Scheduler, Secret Manager),
TiDB Cloud, and the push services of the browser makers (Google, Apple, Mozilla, Microsoft), which receive
the endpoint, the time and an encrypted payload with no health data (ADR 0036 §5). Retention, deletion,
the backup exception (section 6) and the device. **Countries and legal regimes:** because Mi Sueño is
offered in any country (D12), the scope lists the countries where it is offered and the legal regimes
that apply, reviewed with a regulatory adviser (open point 4). Two residual risks written down:

- (a) The Retos `receive_mark` (ADR 0028 §6) and the entries around it allow an approximate inference of
  when the in-therapy flag was cleared. This is inherent to "no day counted while frozen". It is visible
  only to the person and erased with the account (accepted by Orlando, 2026-12-12).
- (b) A device that never contacts the service again keeps its encrypted local data.

### 9. Visibility

Only the person sees their Mi Sueño data (T7). No professional, organisation, Nox or admin-console
access, and no support access to content.

**CBT-I (TCC-I) sharing is out of scope here.** It is deferred to its own branch and its own ADR, which
will amend T7 and the D1 wall. Until that ADR is approved, nothing about it is designed and T7 stands.

## Tests that prove each rule

Every guard marked (M) is mutation-tested.

| # | Rule | Test |
|---|---|---|
| 1 | Notes encrypted; bound to person and note | Integration with a fake KMS: the stored note is not the plain text; swapping ciphertext to another note or person fails to decrypt (M: drop the authenticated data and the swap test fails) |
| 2 | Data key never leaves memory | Redaction test: logs and error reports of a failing note write contain no note text and no key bytes; no repository returns the plain key |
| 3 | Notes never analysed, never in push, logs, AI | dependency-cruiser: the notes module imports no scanner, push or AI module. Push payload test (ADR 0036). Log redaction test with a marker string in a note |
| 4 | Own consent purpose, checked per request; withdrawal deletes | Edge: without `wellness_data_processing` every Mi Sueño route → 403; after withdrawal the next request → 403 (M: skip the check). Contract: the purpose is separate from `health_data_processing`. Integration: a confirmed withdrawal leaves no Mi Sueño row of that person and the account intact |
| 5 | Consent migration is insert-only | Migration test on loopback: up adds the purpose and changes no other row (checksum of existing rows equal); down refuses when a receipt references it |
| 6 | Flag: yes or no, no date, only the person | Schema test: the flag table has no date/time column (M: add `updated_at` and the test fails). No code path sets it except the person's own write; no rule or job writes it (architecture test) |
| 7 | Export complete | Schema-driven test: every table with a person column is in the export or in an explicit exclusion list with a reason (M: add a table and the test fails until classified). The Retos tables are in it |
| 8 | Deletion complete | Schema-driven test: after erase, no row with that person id exists in any table, `reto_days` and `note_keys` included; another person's rows are untouched; a second erase is a no-op (M: skip one table) |
| 9 | Deletion order | Edge unit test: wellness erase runs before the identity delete; a wellness failure stops before identity |
| 10 | Other devices wipe | Integration: after deletion the status route answers "unknown" for that device and "known" for a device of another person; E2E: a device that gets 401 and "unknown" wipes; with "known" it keeps its data (M: wipe on any 401) |
| 11 | Re-erase after restore | Integration of the operator Job against two loopback databases: a person erased after the backup point has no row left in the restored copy; a person not erased is untouched |
| 12 | No personal data in buckets | Terraform check: the wellness SA has no storage role. The export test asserts a streamed response and no bucket client |
| 13 | Help by place, verified, offline | Schema test on the help file: every number has an https source, `verifiedBy` and a date, and labels in four locales; an unverified entry is not rendered (M: render it). E2E in every locale: each notes screen and the menu show the help access; offline it shows the last place's numbers; an unknown place shows the generic directory and no single country's number. CI: a place in both files with different numbers fails. A scan of Mi Sueño locale files finds no monitoring promise (word list approved by Orlando) |
| 14 | The IP is not kept | Edge test: the place route logs no IP and returns only a place code; the wellness service never receives it (contract test) |
| 15 | Only the person sees their data | Cross-person read returns nothing for every route; no admin or Nox route reaches the service (ADR 0034) |

## Conflicts with earlier decisions, and how each is closed

1. **ADR 0025 "no trace" against TiDB backups, the dumps and the 30-day trash:** an explicit exception for
   Mi Sueño (section 6), written in the DPIA and the person's text, with deletions re-applied on restore.
2. **ADR 0025 decision 1 order against a new store:** the wellness erase is placed before the identity account.
3. **ADR 0028 §6 `receive_mark` against B.5 "no therapy date stored":** no date is stored, but positions
   allow an approximate inference; recorded as a DPIA residual risk, accepted by Orlando (section 8).
4. **Generic `created_at`/`updated_at` columns against "no therapy date":** forbidden on the flag table
   and on idempotency records of ADR 0036 (no write kind stored there).
5. **Morpheo's risk-word exception (ADR 0020) against D5 "notes never analysed":** D5 wins in Mi Sueño;
   the help access is the only safeguard.
6. **B.3 "a fixed help access (112 and 024)" against T11 and D12:** T11 wins (newer, 2026-12-12): numbers by
   place (corrected 2026-12-12; earlier drafts said 112 and 024).
7. **ADR 0033 "unknown places get 112" against T11 "a place without a verified number shows a generic
   directory":** Mi Sueño follows T11; ADR 0033 is unchanged for Morpheo.
8. **ADR 0033's numbers chosen from official sources "without a separate approval" against T11 "each number
   verified by the owner":** Mi Sueño shows a number only after Orlando's verification.
9. **T7 against CBT-I:** deferred to its own ADR; T7 stands.

## Decided open points (Orlando, 2026-12-12)

- Other devices after deletion: option A (device status route). Consent withdrawal: option A (deletes all
  Mi Sueño data). Re-erasure after restore: option A (from the retained `identity.account.erased`
  records). Help numbers: by place (T11, replaces the earlier option A). The `receive_mark` residual risk
  is accepted.

## Open points for Orlando

1. **How many days TiDB keeps its automatic backups** (set by hand in TiDB Cloud, not in Terraform). Needed
   for N in the person's text and the DPIA. A) Orlando reads the current value in TiDB Cloud and it is
   written into the DPIA. B) Orlando sets a value for the cluster and it is written into the DPIA and the
   backup runbook.
2. **Verified numbers for the places ADR 0033 does not cover.** A) Launch with the places ADR 0033 covers
   (after Orlando verifies each) and the generic directory everywhere else; add places one by one.
   B) Orlando verifies a fixed list of places before the help access ships (B4).
3. **The generic directory.** A) An in-app list of every verified place, to choose from by hand, which
   works offline. B) A link to an external international directory chosen and verified by Orlando (needs
   network). C) Both.
4. **Countries and legal regimes in the DPIA (D12), with a regulatory adviser.** A) Before any real user,
   the adviser lists the regimes for every place where Mi Sueño is offered. B) The adviser covers the
   EU/EEA before launch, and every other place is reviewed before its first users are accepted.
5. **Age control (B.1: adults only), if the age of majority differs by country.** A) 18 everywhere, and a
   higher age where the place's age of majority is higher, from a table verified by the adviser. B) One
   minimum age for all places, equal to the highest age of majority among them, verified by the adviser.
   C) 18 everywhere, after the adviser confirms it is acceptable for every place.

## Consequences

- One KMS key ring and key (cents a month), one secret DSN, one new consent purpose and its legal texts,
  one help file per place that Orlando verifies.
- Deletion is one call to the wellness service plus the device wipe; backups and dumps hold a deleted
  person's data until they expire, and the person is told so.
- Notes are readable by the running service in memory (service-side encryption, T3), never by the
  database, a dump or a log alone.
- The DPIA update is a gate before real users, not after.
