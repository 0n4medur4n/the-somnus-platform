# ADR 0035 — Mi Sueño: notes encryption, consent, DPIA, export and account deletion

- Status: Proposed (owner approval pending; nothing here may be built until Orlando approves it and issues a numbered task)
- Date: 2026-12-12
- Phase: B1 (scope and technical ADRs)
- Decides: Addendum B §B.2 T3, T7, T8, D5, D7 (the flag), §B.3 (private notes), §B.5
- Number: 0035 is provisional; renumber at merge (see ADR 0034 for the numbers taken).
- Related: ADR 0025 (deletion leaves no trace), ADR 0028 (Retos), ADR 0034 (service), ADR 0036 (offline and push)

## Context

Mi Sueño data is health data (brief §7). T3 asks the service to encrypt notes with Cloud KMS. T8 asks
for an own consent purpose, a DPIA update and an account deletion that clears the service and the
device. ADR 0025 says deletion leaves no trace. TiDB already has automatic backups (daily snapshots with
point-in-time recovery) and Terraform keeps database dumps in the `db-exports` bucket for 90 days plus a
30-day soft delete; the other buckets have a 30-day soft delete (the "trash"). T7 says only the person
sees their data; Orlando has since allowed one exception (CBT-I with explicit consent) that is not
designed here.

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
- What happens to the data on withdrawal: open point 3.
- Adding the purpose is an insert-only migration in `somnus_consent` (production has real receipts). It
  adds rows and changes none; its down step removes the purpose only if no receipt references it. The
  owner runs it, after a dry run against a restored copy, never against the live cluster first.

### 3. The in-therapy flag

- Stored as yes or no only (B.5), plus a version number used to order concurrent changes (ADR 0036 §4).
  Its table has **no date or time column**, no `created_at` or `updated_at`, and no history.
- Only the person sets or clears it, from one explicit control. Nothing infers it: not the diary, not how
  few days were logged, not any rule.
- It pauses TIP-Q01, TIP-H01 and all Retos (D7, ADR 0028 §6). It is never counted or measured (ADR 0028 §7).
- Changes travel inside the single sync endpoint (ADR 0036 §2), so no URL or request log names the change.

### 4. Export

- `GET /v1/mi-sueno/export` (through the edge, rate-limited): one machine-readable JSON file, streamed to
  the person's browser, with every Mi Sueño row of that person: diary entries, naps, habit definitions
  and logs, routines, notes decrypted, the in-therapy flag, reminder settings, push subscriptions (the
  endpoint only, not its keys), devices, `reto_instances`, `reto_days` and `reto_badges`.
- The file is never written to a bucket, so no trash or soft delete ever holds it. The app says the file
  is not encrypted once downloaded.

### 5. Full account deletion

- **Service.** The wellness service erases every row of the person in one transaction, in every table
  (including `note_keys`, so the wrapped data keys go with the notes; `reto_instances`, `reto_days`,
  `reto_badges`; push subscriptions; devices; idempotency records; the receive counter of ADR 0036). A
  second call is a no-op. Nothing is kept: no tombstone, no event, no audit row from the wellness service.
- **Order.** The edge's `deleteAccount` calls the wellness erase after the existing Morpheo, report,
  Drive and notification steps and before the identity account, so a failure leaves the person able to
  try again (ADR 0025 decision 1).
- **Device.** The device that asked wipes Mi Sueño local data (IndexedDB database and its key) after the
  edge confirms. Other devices: open point 2.
- **Backups.** Deletion is immediate in the live database. Copies in TiDB's automatic backups disappear
  when each backup leaves its retention window; copies in dumps in `db-exports` disappear after 90 days
  plus the 30-day soft delete. Backups are not used for processing. A restore of `somnus_wellness` is
  never put back into service before the deletions made after the backup point are applied again; how
  the list of those deletions is kept is open point 4. The real TiDB retention window is set by hand in
  TiDB Cloud and is not in Terraform; it must be read and written into the DPIA.
- **Trash.** Mi Sueño writes no personal data to any Cloud Storage bucket (the export is streamed, Apolo
  holds no personal data), so the 30-day soft delete of the buckets never holds Mi Sueño personal data.
  The wellness service account has no Cloud Storage role (ADR 0034 §6).
- **KMS.** The key ring and key are not per person and are never destroyed by an account deletion; the
  person's wrapped data key is erased with the account.

### 6. DPIA scope (update before any real data, B.5)

The DPIA gains a Mi Sueño section with: diary, naps, habits, routines, reminder time (it reveals a
routine), private notes (KMS), the in-therapy flag (**health data**), **push subscriptions** (personal
data: the endpoint identifies one browser installation), device ids, idempotency records, Retos tables
and the aggregates of ADR 0028 §7. Legal basis: explicit consent (Art. 9(2)(a)). Processors and
recipients: Google Cloud (Cloud Run, KMS, Scheduler, Secret Manager), TiDB Cloud, and the push services
of the browser makers (Google, Apple, Mozilla, Microsoft), which receive the endpoint, the time and an
encrypted payload with no health data (ADR 0036 §5). Retention, deletion, backups and the device. Two
residual risks written down: (a) the Retos `receive_mark` (ADR 0028 §6) and the entries around it allow
an approximate inference of when the flag was cleared; this is inherent to "no day counted while
frozen", visible only to the person and erased with the account; (b) a device that never comes back
keeps encrypted local data until open point 2 is closed.

### 7. Help access (112 and 024)

- A fixed help access with 112 and 024 is shown on every notes screen and in the Mi Sueño menu. It is
  the only safeguard. Nothing in Mi Sueño says or implies that notes are read, watched or monitored.
- It works offline (bundled text and `tel:` links, no network call).

### 8. Visibility

Only the person sees their Mi Sueño data (T7). No professional, organisation, Nox or admin-console
access, and no support access to content. The CBT-I exception is open point 1 and is not designed.

## Tests that prove each rule

Every guard marked (M) is mutation-tested.

| # | Rule | Test |
|---|---|---|
| 1 | Notes encrypted; bound to person and note | Integration with a fake KMS: the stored note is not the plain text; swapping ciphertext to another note or person fails to decrypt (M: drop the authenticated data and the swap test fails) |
| 2 | Data key never leaves memory | Redaction test: logs and error reports of a failing note write contain no note text and no key bytes; no repository returns the plain key |
| 3 | Notes never analysed, never in push, logs, AI | dependency-cruiser: the notes module imports no scanner, push or AI module. Push payload test (ADR 0036). Log redaction test with a marker string in a note |
| 4 | Own consent purpose, checked per request | Edge: without `wellness_data_processing` every Mi Sueño route → 403; after withdrawal the next request → 403 (M: skip the check). Contract: the purpose is separate from `health_data_processing` |
| 5 | Consent migration is insert-only | Migration test on loopback: up adds the purpose and changes no other row (checksum of existing rows equal); down refuses when a receipt references it |
| 6 | Flag: yes or no, no date, only the person | Schema test: the flag table has no date/time column (M: add `updated_at` and the test fails). No code path sets it except the person's own write; no rule or job writes it (architecture test) |
| 7 | Export complete | Schema-driven test: every table with a person column is in the export or in an explicit exclusion list with a reason (M: add a table and the test fails until classified). The Retos tables are in it |
| 8 | Deletion complete | Schema-driven test: after erase, no row with that person id exists in any table, `reto_days` and `note_keys` included; another person's rows are untouched; a second erase is a no-op (M: skip one table) |
| 9 | Deletion order | Edge unit test: wellness erase runs before the identity delete; a wellness failure stops before identity |
| 10 | No personal data in buckets | Terraform check: the wellness SA has no storage role. The export test asserts a streamed response and no bucket client |
| 11 | Help access everywhere notes are | E2E in every locale: each notes screen and the menu show 112 and 024 as `tel:` links, also offline; a scan of Mi Sueño locale files finds no monitoring promise (word list approved by Orlando) |
| 12 | Only the person sees their data | Cross-person read returns nothing for every route; no admin or Nox route reaches the service (ADR 0034) |

## Conflicts with earlier decisions, and how each is closed

1. **ADR 0025 "no trace" against TiDB backups and the dumps:** closed by section 5: immediate in live
   data, gone from backups when they expire, deletions re-applied on any restore (open point 4).
2. **ADR 0025 decision 1 order against a new store:** the wellness erase is placed before the identity account.
3. **ADR 0028 §6 `receive_mark` against B.5 "no therapy date stored":** no date is stored, but positions
   allow an approximate inference; recorded as a DPIA residual risk (section 6).
4. **Generic `created_at`/`updated_at` columns against "no therapy date":** forbidden on the flag table
   and on idempotency records of ADR 0036 (no write kind stored there).
5. **T7 "only the person" against the CBT-I exception (Orlando):** T7 stays the default; open point 1.
6. **Morpheo's risk-word exception (ADR 0020) against D5 "notes never analysed":** D5 wins in Mi Sueño;
   the fixed help access is the only safeguard.
7. **Fixed 112 and 024 against ADR 0033 (emergency numbers by place):** open point 5.
8. **Brief §3/DPIA say OpenAI runs in the US with no EU residency; Orlando says EU residency and a DPA are
   in place:** not relevant to Mi Sueño while it uses no AI (ADR 0034 open point 2); the DPIA text must be
   brought in line separately.

## Open points for Orlando

1. **CBT-I visibility exception** (not designed). *Consent:* A) a new purpose per therapy relationship,
   naming the professional, separate from everything else; B) reuse `professional_sharing` with a
   Mi Sueño scope. *Who sees what:* A) the weekly view only, never notes; B) diary and habits, never notes;
   C) the person chooses item by item, notes never included unless chosen one by one. *How:* A) a live,
   read-only view while consent lasts, no copy; B) a copy into the therapy record in Nox. *Revocation:*
   A) access ends at once and nothing was copied; B) access ends at once, copies already in Nox stay there
   under Nox's rules. Needs its own ADR, consent text and DPIA change.
2. **Other devices after account deletion.** A) Each device keeps a random device secret; when it gets
   401, it asks an anonymous status endpoint whether that device still exists, and wipes if not
   (recommended). B) A data-free "wipe" push to every subscribed device. C) Local data expires after N
   days without a successful sync (loses unsynced offline writes).
3. **Consent withdrawal.** A) Withdrawing deletes all Mi Sueño data, like account deletion, after a
   confirmation (recommended). B) Withdrawing blocks all processing and deletes after N days unless consent
   is given again.
4. **Re-applying deletions after a restore.** A) Read the account-deletion events already kept in the
   audit database (identifiers and hashes only) and re-erase those persons in the restored copy
   (recommended). B) Exclude `somnus_wellness` from the `db-exports` dumps, leaving only TiDB's own
   backups, plus A. Either way: confirm TiDB's retention window.
5. **Help numbers.** A) Fixed 112 and 024 everywhere, as decided (recommended for B4). B) The numbers by
   place of ADR 0033, with 112 and 024 as the default.

## Consequences

- One KMS key ring and key (cents a month), one secret DSN, one new consent purpose and its legal texts.
- Deletion is one call to the wellness service plus the device wipe; backups hold a deleted person's
  data until they expire.
- Notes are readable by the running service in memory (service-side encryption, T3), never by the
  database, a dump or a log alone.
- The DPIA update is a gate before real users, not after.
