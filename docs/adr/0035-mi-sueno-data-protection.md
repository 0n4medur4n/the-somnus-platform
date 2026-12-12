# ADR 0035 — Mi Sueño: notes encryption, consent, age, DPIA, help access, export and account deletion

- Status: Accepted with changes (Orlando, 2026-12-12). Nothing here may be built until Orlando issues a numbered task.
- Date: 2026-12-12
- Phase: B1 (scope and technical ADRs)
- Decides: Addendum B §B.1 (age control), §B.2 T3, T7, T8, T11, D5, D7 (the flag), D12, §B.3 (private notes), §B.5, UP-01, UP-11, UP-12
- Number: 0035 is provisional; renumber at merge (see ADR 0034 for the numbers taken).
- Source of truth: Addendum B (T12). Where this ADR and the Addendum disagree, the Addendum wins and this ADR is corrected.
- Related: ADR 0025 (deletion leaves no trace), ADR 0028 (Retos), ADR 0033 (numbers by place, Morpheo), ADR 0034 (service), ADR 0036 (offline and push)

## Context

Mi Sueño data is health data (brief §7). T3 asks the service to encrypt notes with Cloud KMS. T8 asks
for an own consent purpose, a DPIA update and an account deletion that clears the service and the
device. ADR 0025 says deletion leaves no trace. The TiDB cluster is TiDB Starter (free tier) with a daily
automatic backup kept **1 day** (owner's status document, November 2026, and the TiDB documentation; to
be verified in the console by the owner). Terraform keeps database dumps in the `db-exports` bucket: live
objects are deleted after **90 days** (`environments/dev/main.tf`, line 577) and a deleted object stays
recoverable for **30 days** of soft delete (`object_recovery_seconds = 2592000`, line 76), so a dump can
exist for up to **120 days**; the export from TiDB into that bucket is not wired yet (the bucket's
comment, lines 560-569). The other buckets also have the 30-day soft delete (the "trash"). Mi Sueño is
offered to everyone in any country (D12); its help access shows numbers by place (T11); it is for adults
only, with age control at sign-up (B.1). T7: only the person sees their data.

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
- **Withdrawal deletes all Mi Sueño data** (service and device), as account deletion does (section 6),
  after the person confirms. The account itself stays.
- Adding the purpose is an insert-only migration in `somnus_consent` (production has real receipts). It
  adds rows and changes none; its down step removes the purpose only if no receipt references it. The
  owner runs it, after a dry run against a restored copy, never against the live cluster first.

### 3. Age control at sign-up (UP-01)

- **The minimum age is 18, or the age of majority of the person's country if that is higher**
  (Orlando, 2026-12-12).
- **The person declares their country at sign-up.** The country suggested from the connection's IP (the
  edge's place code, section 8) only pre-selects an option; it never decides. The declared country wins.
- The ages of majority are Mi Sueño content: a versioned file in `docs/product/mi-sueno/age/`, validated
  by Zod, one entry per country with the age, its source, the reviewer and the review date. **No value is
  written until the regulatory adviser has reviewed that country** (section 9); no age is invented here.
- **The check runs in the wellness service**, not only in the app. The app sends the declared country and
  the person's confirmation that they are at least the required age; the service computes the required
  age itself (the higher of 18 and the reviewed entry for that country) from the file version it holds and
  refuses activation if the confirmation is missing or was made for a lower age. A country with no reviewed
  entry is not offered yet: the service refuses activation for it (open point 3). The text of that screen
  is content for Orlando (`BORRADOR – Orlando`).
- **Only what is needed is stored:** the declared country code and the version of the age file that was
  applied. No date of birth, no age, no document. If the person changes their declared country, the check
  runs again for the new country.
- The declared country is not the help country: the help screen keeps its own choice on the device
  (section 8).

### 4. The in-therapy flag

- Stored as yes or no only (B.5), plus a version number used to order concurrent changes (ADR 0036 §4).
  Its table has **no date or time column**, no `created_at` or `updated_at`, and no history.
- Only the person sets or clears it, from one explicit control (at sign-up, UP-01, and in settings,
  UP-11). Nothing infers it: not the diary, not how few days were logged, not any rule.
- It pauses TIP-Q01, TIP-H01 and all Retos (D7, ADR 0028 §6). It is never counted or measured (ADR 0028 §7).
- Changes travel inside the single sync endpoint (ADR 0036 §2), so no URL or request log names the change.

### 5. Export (UP-11: one step)

- `GET /v1/mi-sueno/export` (through the edge, rate-limited): one machine-readable JSON file, streamed to
  the person's browser, with every Mi Sueño row of that person: diary entries, naps, habit definitions
  and logs, routines, notes decrypted, the in-therapy flag, the declared country and the age-file version,
  settings (reminders, day/night cut-off), push subscriptions (the endpoint only, not its keys), devices,
  Apolo reading positions (UP-08, phase B7), `reto_instances`, `reto_days` and `reto_badges`.
- The file is never written to a bucket. The app says the file is not encrypted once downloaded.

### 6. Full account deletion (UP-11: one step)

- **Service.** The wellness service erases every row of the person in one transaction, in every table
  (including `note_keys`, so the wrapped data keys go with the notes; `reto_instances`, `reto_days`,
  `reto_badges`; the declared country; push subscriptions; devices; Apolo reading positions; idempotency
  records; the receive counter of ADR 0036). A second call is a no-op. Nothing is kept: no tombstone, no
  event, no audit row from the wellness service.
- **Order.** The edge's `deleteAccount` calls the wellness erase after the existing Morpheo, report,
  Drive and notification steps and before the identity account, so a failure leaves the person able to
  try again (ADR 0025 decision 1).
- **Device.** The device that asked wipes Mi Sueño local data (IndexedDB database, its key and the help
  country choice) after the edge confirms. **Other devices:** each device keeps a random device secret
  registered with the service; when a device gets a 401, it asks an anonymous status route (through the
  edge, rate-limited) whether that device still exists, and wipes its Mi Sueño data if not. The route
  answers only "known" or "unknown" and reveals nothing else.
- **KMS.** The key ring and key are not per person and are never destroyed by an account deletion; the
  person's wrapped data key is erased with the account.

### 7. Backups and the trash: an explicit exception to ADR 0025

ADR 0025 says deletion leaves no trace. **For Mi Sueño, retention in backups and in the 30-day trash is
an explicit exception to it** (B.5):

- Deletion is immediate in the live database. A copy of `somnus_wellness` stays in TiDB's automatic
  backup until that backup expires: **1 day today, to be verified in the console by the owner**. A copy
  inside a database dump in `db-exports` stays until the dump is deleted (**90 days**) and then for the
  **30 days** of that bucket's soft delete (the trash): **up to 120 days**. Mi Sueño writes no other
  personal data to any bucket (the export is streamed, Apolo holds no personal data); the wellness
  service account has no Cloud Storage role.
- **Before real Mi Sueño users, the backup retention must be raised, or the export to the `db-exports`
  bucket completed** (Orlando, 2026-12-12): one day of backups is not enough to recover. Which one is open
  point 1; the number of days shown to the person follows from it.
- Backups are not used for processing. **After any restore of `somnus_wellness`, deletions are applied
  again before it goes back into service:** an operator Job, run by the owner, reads the retained
  `identity.account.erased` records written after the backup point (identifiers only, kept in identity's
  own audit table, read through identity's interface) and calls the wellness erase for each person. No
  service reads another's database.
- **What the DPIA must say:** that this exception exists; the data concerned (all Mi Sueño data,
  including KMS-encrypted notes and their wrapped keys); the maximum time it can remain (the TiDB backup
  retention as verified, and up to 120 days for dumps); that backups are not used for processing; that
  deletions are re-applied on restore; and who can reach backups.
- **What the text shown to the person must say** (when they delete their account or withdraw consent, and
  in the privacy texts): their Mi Sueño data is deleted from the live service at once; copies in security
  backups are deleted automatically when each backup expires, at most N days later; until then they are
  used for nothing; and if a backup is ever restored, the deletion is applied again. N is the longest of
  the retentions above once open point 1 is closed. The wording is drafted by legal and approved by
  Orlando; it is not drafted here.

### 8. Help access by place (T11, UP-12)

- A fixed help access is shown on every notes screen and in the Mi Sueño menu. It is the only safeguard.
  Nothing in Mi Sueño says or implies that notes are read, watched or monitored.
- **It shows the emergency and helpline numbers of one country, and always says which country.** The
  person can change the country on that screen at any time. **The person's choice wins and is kept on the
  device** (outside the encrypted store, so help never depends on decryption; it is not sent to the
  service).
- **The country from the IP is only a suggestion**, used when the person has made no choice on that
  device. It is taken as in ADR 0033: the edge reads the connection's IP in memory, looks it up in its
  local DB-IP database and returns only a place code; the IP is never sent, logged or stored, and the
  wellness service never receives it. The privacy texts and the DPIA name this use of the IP.
- **A country without a verified number shows the generic directory, never a default number.** The
  generic directory is a list inside the app of every country with verified numbers, to choose from by
  hand; it works offline.
- **The numbers live in Mi Sueño's own versioned content**, verified by Orlando: a file in
  `docs/product/mi-sueno/help/`, validated by Zod: per country, the numbers, each with an https official
  source, `verifiedBy: Orlando` and the verification date, and the labels in es, en, ca and fr. An entry
  without Orlando's verification is never shown. CI builds it into the app bundle; the help screen and its
  `tel:` links make no network call.
- **They are never read from the private clinical submodule**, not at build time and not at run time.
  ADR 0033's directory is only a reference for which countries to cover first: according to ADR 0033's
  text, Spain (by community) and, since its 2026-12-06 amendment, Canada, Latin America and Puerto Rico.
  **Countries beyond that coverage are added one by one after launch**, each verified by Orlando, and show
  the generic directory until then. No number is invented here.

### 9. DPIA scope (update before any real user, B.5)

The DPIA gains a Mi Sueño section with: diary, naps, habits, routines, settings (reminder time and
day/night cut-off reveal a routine), private notes (KMS), the in-therapy flag (**health data**), **push
subscriptions** (personal data: the endpoint identifies one browser installation), device ids and
device secrets, the declared country and the age-file version, Apolo reading positions, idempotency
records, Retos tables, the aggregates of ADR 0028 §7, and the place code read from the IP. Processors and
recipients: Google Cloud (Cloud Run, KMS, Scheduler, Secret Manager), TiDB Cloud, and the push services of
the browser makers (Google, Apple, Mozilla, Microsoft), which receive the endpoint, the time and an
encrypted payload with no health data (ADR 0036 §6). Retention, deletion, the backup exception (section 7)
and the device.

**Countries and legal regimes (D12).** Every country where Mi Sueño is offered is reviewed with a
regulatory adviser **before the first real user**: the regime that applies, the legal basis, the age of
majority (section 3) and any transfer rule. **This ADR claims no country as covered and states no legal
conclusion;** the legal basis (explicit consent is the proposal under the GDPR) is confirmed by the adviser
for each regime. A country that has not been reviewed is not offered.

Two residual risks written down:

- (a) The Retos `receive_mark` (ADR 0028 §6) and the entries around it allow an approximate inference of
  when the in-therapy flag was cleared. This is inherent to "no day counted while frozen". It is visible
  only to the person and erased with the account (accepted by Orlando, 2026-12-12).
- (b) A device that never contacts the service again keeps its encrypted local data.

### 10. Visibility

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
| 6 | Age: 18 or the country's age of majority if higher, checked on the server | Unit, with fixture entries only (no real country values): required age = max(18, entry); an entry of 21 requires 21, an entry of 16 requires 18 (M: use the entry alone, or 18 alone, and a case fails). Integration: a confirmation for a lower age than required, or none, is refused by the service even when the app is bypassed (M: trust the app's age). A country with no reviewed entry is refused. The IP suggestion never changes the required age: a declared country Y with an IP placed in X uses Y. Schema test: no date of birth or age column (M: add one). Changing the declared country re-runs the check |
| 7 | Flag: yes or no, no date, only the person | Schema test: the flag table has no date/time column (M: add `updated_at` and the test fails). No code path sets it except the person's own write; no rule or job writes it (architecture test) |
| 8 | Export complete | Schema-driven test: every table with a person column is in the export or in an explicit exclusion list with a reason (M: add a table and the test fails until classified). The Retos tables and the declared country are in it |
| 9 | Deletion complete | Schema-driven test: after erase, no row with that person id exists in any table, `reto_days` and `note_keys` included; another person's rows are untouched; a second erase is a no-op (M: skip one table) |
| 10 | Deletion order | Edge unit test: wellness erase runs before the identity delete; a wellness failure stops before identity |
| 11 | Other devices wipe | Integration: after deletion the status route answers "unknown" for that device and "known" for a device of another person; E2E: a device that gets 401 and "unknown" wipes, including the help choice; with "known" it keeps its data (M: wipe on any 401) |
| 12 | Re-erase after restore | Integration of the operator Job against two loopback databases: a person erased after the backup point has no row left in the restored copy; a person not erased is untouched |
| 13 | No personal data in buckets | Terraform check: the wellness SA has no storage role. The export test asserts a streamed response and no bucket client |
| 14 | Help: says the country, person's choice wins, no default number, offline | E2E in every locale: each notes screen and the menu show the help access and name the country shown; the person changes the country and the choice survives a reload and offline use; with a choice made, a different IP suggestion does not change it (M: let the suggestion override the choice); a country with no verified entry shows the generic directory and no number (M: fall back to a default number). Schema test on the help file: every number has an https source, `verifiedBy` and a date, and labels in four locales; an unverified entry is not rendered (M: render it). A scan of Mi Sueño locale files finds no monitoring promise (word list approved by Orlando) |
| 15 | Help numbers never come from the clinical submodule | Build test: the app build and its scripts read no path under `services/morpheo-service/clinical/` and the help bundle comes only from `docs/product/mi-sueno/help/` (M: import the clinical file and the test fails) |
| 16 | The IP is not kept | Edge test: the place route logs no IP and returns only a place code; the wellness service never receives it (contract test) |
| 17 | Only the person sees their data | Cross-person read returns nothing for every route; no admin or Nox route reaches the service (ADR 0034) |

## Conflicts with earlier decisions, and how each is closed

1. **ADR 0025 "no trace" against TiDB backups, the dumps and the 30-day trash:** an explicit exception for
   Mi Sueño (section 7), written in the DPIA and the person's text, with deletions re-applied on restore.
2. **ADR 0025 decision 1 order against a new store:** the wellness erase is placed before the identity account.
3. **ADR 0028 §6 `receive_mark` against B.5 "no therapy date stored":** no date is stored, but positions
   allow an approximate inference; recorded as a DPIA residual risk, accepted by Orlando (section 9).
4. **Generic `created_at`/`updated_at` columns against "no therapy date":** forbidden on the flag table
   and on idempotency records of ADR 0036 (no write kind stored there).
5. **Morpheo's risk-word exception (ADR 0020) against D5 "notes never analysed":** D5 wins in Mi Sueño;
   the help access is the only safeguard.
6. **ADR 0033 "unknown places get 112" against T11 "a place without a verified number shows a generic
   directory":** Mi Sueño follows T11 and never shows a default number; ADR 0033 is unchanged for Morpheo.
7. **ADR 0033 takes numbers from official sources "without a separate approval" and keeps them in the
   private clinical submodule, against T11 "each number verified by the owner" and Mi Sueño's own
   content:** Mi Sueño keeps its own verified file and never reads the submodule; ADR 0033 is only a
   reference for coverage.
8. **D12 "offered in any country" against "every country is reviewed before the first real user" and the
   age table:** a country that has not been reviewed is not offered yet (open point 3).
9. **Earlier drafts of this ADR said "TiDB daily snapshots with point-in-time recovery"** (taken from
   `internal/docs/runbooks/backup-restore.md`, lines 29-31): replaced by the owner's status, Starter with
   1 day, to be verified in the console. The runbook disagrees and must be checked.
10. **T7 against CBT-I:** deferred to its own ADR; T7 stands.

## Decided open points (Orlando, 2026-12-12)

- Other devices after deletion: device status route. Consent withdrawal: deletes all Mi Sueño data.
  Re-erasure after restore: from the retained `identity.account.erased` records. Help: by country, the
  person's choice wins and is kept on the device, IP only a suggestion, generic directory inside the app,
  numbers in Mi Sueño's own verified content, countries beyond ADR 0033's coverage added one by one after
  launch. Countries and legal regimes: all reviewed with an adviser before the first real user. Age: 18 or
  the country's age of majority if higher, declared country. The `receive_mark` residual risk is accepted.
  TiDB backups: 1 day today, to be verified, and raised or replaced by the bucket export before real users.

## Open points for Orlando

1. **Recovery before real Mi Sueño users** (TiDB keeps backups 1 day today, to be verified in the console).
   A) Raise the TiDB backup retention (this may need a paid plan). B) Complete the export from TiDB into the
   `db-exports` bucket (up to 120 days of retention). C) Both. N in the person's text follows from it.
2. **The adviser's review list.** A) The countries of ADR 0033's coverage first, then country by country.
   B) A fixed list of countries chosen by Orlando before the review starts.
3. **A country that is not reviewed yet** (no age entry). A) Mi Sueño is not offered there: activation is
   refused until the review is done (as written in section 3). B) The person may use Mi Sueño only after
   the country is added; the sign-up keeps their choice and says so (needs new content approved by Orlando).

## Consequences

- One KMS key ring and key (cents a month), one secret DSN, one new consent purpose and its legal texts,
  two content files that Orlando and the adviser verify (help numbers, ages of majority).
- Deletion is one call to the wellness service plus the device wipe; backups and dumps hold a deleted
  person's data until they expire, and the person is told so.
- Notes are readable by the running service in memory (service-side encryption, T3), never by the
  database, a dump or a log alone.
- The DPIA update and the country review are gates before real users, not after.
