# ADR 0036 — Mi Sueño: offline base, receive order, device encryption and web push

- Status: Accepted (approved by the owner, Orlando, 2026-12-12). Nothing here may be built until Orlando issues a numbered task.
- Date: 2026-12-12
- Phase: B1 (scope and technical ADRs)
- Decides: Addendum B §B.2 T4, T5, T9, §B.4 (offline, push), device-side encryption of notes (B.8);
  the receive order that ADR 0028 §6 needs (`receive_mark`); UP-02, UP-06, UP-11 offline behaviour
- Number: 0036 is provisional until the PR; renumber at merge (see ADR 0034 for the numbers taken).
- Source of truth: Addendum B (T12). Where this ADR and the Addendum disagree, the Addendum wins and this ADR is corrected.
- Related: ADR 0028 (Retos), ADR 0034 (service), ADR 0035 (data protection)

## Context

T4 asks for full offline use from the start: a service worker, IndexedDB and idempotent sync (UP-06:
"the week loads offline"). Notes on the device must use a non-exportable browser key. T5 asks for web
push for testing, behind a channel that can later serve mobile apps. ADR 0028 §6 decides Retos' freeze
by "the service's receive order, not the date", and needs this ADR to define it. PR 7 is merged; the app
and console CSP are Report-Only apart from `frame-ancestors 'none'`, and a separate PR will enforce them
(B.8, `docs/security/hosting-headers.md` on `main`). Every rule here must hold in both modes.

## Decision

### 1. Offline base

- A service worker at `/sw.js` (Hosting already serves it with `no-cache` and `nosniff` on `main`)
  precaches the app shell only: HTML, hashed JS and CSS, fonts, locale files, the help screen and its
  help data (ADR 0035 §8).
- **It never caches `/v1/**` responses** in Cache Storage. Mi Sueño data on the device lives only in
  IndexedDB, encrypted (section 3).
- IndexedDB (through `idb`, B.4) holds: the person's records, the provisional Reto state (ADR 0028 §5),
  the in-therapy flag, and the **outbox**: the queue of writes not yet confirmed.
- Sync runs when the app opens, when the browser goes online, and after each write. It does not depend
  on Background Sync (not available in WebKit).
- Sign-out: if the outbox is not empty and the device is online, sync first. If offline, the app says
  how many changes are not yet saved (a count, no content) and wipes only after the person confirms.
  Then the Mi Sueño database and its key are deleted. If a different person signs in on the device, the
  previous person's Mi Sueño data is wiped first, outbox included.
- The app asks for persistent storage (`navigator.storage.persist()`). Safari may delete site storage
  after 7 days without use unless the app is on the Home Screen; unsynced writes can be lost then, and
  the reminder settings screen says so.

### 2. Sync: one endpoint, idempotent, in device order

- All Mi Sueño writes go through **one** route, `POST /v1/mi-sueno/sync` (through the edge, CSRF as every
  write). Each item: `idempotencyKey` (random UUIDv4 from `crypto.randomUUID()`, never UUIDv7, which
  carries a time), `deviceId`, `deviceSeq`, `kind`, `payload`, and for flag changes `basedOnFlagVersion`.
  No URL, query string or header names the kind, so request logs never show which write it was (a flag
  change looks like any other sync). Reads use `GET /v1/mi-sueno/state` and the export (ADR 0035).
- `deviceId`: a random UUIDv4 created at first Mi Sueño use after sign-in, deleted at sign-out. It is not
  derived from the device. `deviceSeq`: 1, 2, 3… in the order the device wrote the items. The device also
  holds the random device secret of ADR 0035 §6.
- The device sends its outbox strictly in order and removes an item only when the service answers for
  it. Each item gets one final answer: `applied`, `replayed` (already processed) or `refused` (with a
  stable error code). A refused item is final too; the device moves on.
- The service keeps, per (person, device), the highest `deviceSeq` processed. It refuses an item whose
  `deviceSeq` leaves a gap (the device must send the missing one first), and answers `replayed` for one
  at or below the highest. The same idempotency key returns `replayed` and never a second effect.
- Processed keys are kept for the last 1,000 items of each device, then dropped oldest first; older
  replays are caught by the `deviceSeq` check. **Idempotency records store no kind, no payload, no
  result body and no date.** A replay returns the current state, not a stored result.

### 3. Device encryption (decided, option A)

- One AES-GCM 256-bit key per person per device, created with WebCrypto as **non-extractable**
  (`extractable: false`) and stored as a `CryptoKey` in IndexedDB. It is local only; it is not wrapped by
  any key of the service, so Mi Sueño opens offline from a cold start.
- **Every Mi Sueño record on the device is encrypted with it, not only notes:** diary, habits,
  routines, notes, **the local copy of the in-therapy flag, the local Reto state**, settings and the
  outbox. IndexedDB keys and indexes contain only opaque ids and the local date; everything else is
  inside the ciphertext. Random 96-bit nonce per record; the authenticated data binds the store, the
  record id and the person. The only plain item is the help country choice (ADR 0035 §8).
- What it gives: no script can export the key (a script injected into the page could still use it while
  it runs), and deleting the key makes any leftover record unreadable. What it does not give: protection
  against someone using the unlocked device, or holding a full copy of the browser profile.

### 4. The per-person receive order

The service gives every write it stores for a person a **receive position**: an integer, strictly
increasing per person, assigned by the service. **It is never a date** and is never compared with a date.

- One counter row per person (`person_sequences`). In the same transaction that stores a write, the
  service locks that row, adds 1 and stamps the write with the new value. The lock makes writes of one
  person apply one at a time, in a total order. No AUTO_INCREMENT (in TiDB it is unique but not monotonic
  across servers), no timestamp, no clock of any device.
- Every stored write gets a position: diary entries and edits, deletions, habit and routine logs, notes,
  the in-therapy flag set and clear, Reto start, extend and choose, settings. A record's position is the
  position of its last write, so an edit received during a freeze is a write received during the freeze.
- A replayed item keeps its first position and gets no new one. A refused item gets no position.
- **Anything that decides by position decides as if writes were applied one by one in position order:**
  the effect of a write depends only on writes with smaller positions. Retos (ADR 0028 §2, §6) evaluates
  an entry in the transaction that stores it, so for a queue [entry, set flag] the entry is dealt with
  before the freeze.
- **Queued offline writes.** One device's outbox reaches the service in the order the device wrote it
  (section 2), so its positions keep that order however long it was offline: [set flag, entry, clear
  flag] gives positions p < q < r, and the entry falls inside the freeze.
- **Two devices.** Writes of different devices interleave in the order the service stores them; there is
  no merge by local time. If device A sets the flag while device B is offline, B's queued entries
  received after the set are inside the freeze. If B stays offline across the whole pause and syncs after
  the clear, its entries come after the clear (ADR 0028 §6 (b), pinned there).
- **Concurrent flag changes (decided, option A).** The flag has a version. A flag change carries the
  version the device last knew (counting its own queued changes). If it matches, it is applied. If it does
  not match: a stale **set** is still applied (pausing is the safe side), and a stale **clear** is
  refused; the app shows the current value and the person decides again. A refused clear leaves the
  following items of that queue inside the freeze.
- `receive_mark` of ADR 0028 refers to this position. "The highest position at the moment of the clear"
  is the position of the clear write itself.

### 5. Days computed on the device: "pending sync"

**Decided (Orlando, 2026-12-12):**

- The device may compute Reto days from its local logs so the person sees them at once, but it shows them
  as **"pending sync"**, visibly different from counted days. **They count only when the service
  confirms them** (ADR 0028 §2). **A pending day never counts toward progress or a badge:** the progress
  number is the service's count, and pending days are shown beside it, never added to it.
- **A badge appears only after the service confirms it.** The device never shows a badge, a completion
  animation or a completed state on its own.
- **A valid day is retried until it is confirmed and never disappears** while it is waiting.
- **A day the service rejects for a stated reason must never have been shown as counted.** Pending is not
  counted, so this holds by construction; no screen may present a pending day as counted.
- **No failure message.** No new user-facing message is added for any case below; the existing rule "a
  missed day shows no failure message" stays.
- The same applies to any other figure the device computes before sync: it is provisional until the
  service's answer replaces it.

**The cases in which the service may not confirm a day the device showed as pending** (closed list; a new
case needs a change to this ADR):

| # | Case | What the service does | Kind |
|---|---|---|---|
| P1 | The write has not reached the service yet: offline, or still in the outbox | Nothing yet | Valid, waiting |
| P2 | Transient failure: network error, timeout, 5xx, rate limit (429), expired session (401 while the device still exists, ADR 0035 §6) | Nothing applied | Valid, waiting |
| P3 | `deviceSeq` gap: an earlier item of the same device has not arrived | Refuses the item until the earlier one is sent (section 2) | Valid, waiting |
| P4 | The entry is received while the in-therapy flag is set: set on another device, or a stale clear from this device was refused (section 4) | Stores the entry, never counts it (ADR 0028 §6) | Not counted, by rule |
| P5 | The Reto is not active on the service for that day: completed or closed elsewhere, another Reto started on another device (one active slot), or the window already ended by the service's dates | Stores the entry, counts nothing for that instance | Not counted, by rule |
| P6 | The Reto start made on the device is refused: the flag is set, or another Reto already holds the active slot | Refuses the start with a stable code | Rejected, stated reason |
| P7 | The entry the day depends on was deleted or edited (on this or another device) before the service evaluated it, so the service's evaluator answers no | Counts nothing for that day | Not counted, by rule |
| P8 | The device's evaluator and the service's evaluator disagree (a defect, or a different catalogue version) | Counts what the service's evaluator says | Not counted, by rule |
| P9 | The item fails the service's validation (it should not: the device validates with the same Zod schema before queueing) | Refuses the item with a stable code | Rejected, stated reason |
| P10 | The local data is wiped before sync: sign-out confirmed offline, another person signs in, or Safari clears storage (section 1) | Never receives it | Lost with the device data (the person was shown the count of unsaved changes, where possible) |

**Behaviour (decided, option A, Orlando, 2026-12-12; B.9 rule 11):**

- *P1 to P3 (valid, waiting):* the day stays shown as pending, the item stays in the outbox and is retried
  (on open, on going online, after each write, with back-off), and the day never disappears. Nothing else
  is shown.
- *P4 to P9 (not counted by rule, or rejected with a stated reason):* when the service's answer replaces
  the local state, the pending marker for that day is removed and the screen shows the service's state
  (for P4 and P6 the paused Reto, for P5 and P6 the Reto the service has, for P9 the entry is not saved).
  No message, no notice, no wording about loss: the day was never shown as counted.
- *Prevention, so these cases stay rare:* the device shows a day as pending only if its local validation
  passed with the same schema, it knows of no freeze, its Reto instance is active, and its catalogue
  version equals the instance's pinned version (P4, P5, P8, P9).
- *P8 is caught by a test, never by logging a person's data.* The device evaluators
  (`apps/somnus-app/src/lib/retos/`) and the service evaluators
  (`services/somnus-wellness-service/src/domain/retos/`) run against the same conformance fixtures
  (`docs/product/mi-sueno/retos/conformance/`, ADR 0028 §2) in CI, and a mismatch fails the build. No
  per-person logging, event, counter or error report records a P8 case or any other pending-day case.
- *P10:* as section 1 (the count of unsaved changes before a confirmed sign-out; nothing after a wipe).

### 6. Web push: the diary reminder

- **The person gets at most one reminder per day for all of Mi Sueño.** It is the diary reminder, and
  there is no other reminder in Mi Sueño (ADR 0028 rule 7). "Every 15 minutes" (below) is only how often
  the scheduler looks for reminders that are due; it never means more than one reminder a day. Reminder
  settings per person (UP-01, UP-11): on or off, a local time, a time zone, and the local date of the last
  reminder sent. The dispatch sets that date in the same transaction that decides to send, so a second run
  on the same day sends nothing. One reminder per person per day, delivered to each of that person's
  subscribed devices with the same topic, so a newer one replaces an older one.
- **The text carries no health data.** The payload is a message key only (`{"k":"diary_reminder","v":1}`),
  encrypted by Web Push (RFC 8291) with VAPID (RFC 8292). The service worker shows the localized text
  from the bundled locale files: no name, number, rating, Reto, flag or note. The text is
  `BORRADOR – Orlando` until approved.
- The wellness service sends its own push, behind a `ReminderChannel` interface with a Web Push adapter.
  Future native apps add an adapter (FCM or APNs) without changing the reminder rule (T5).
- **Web Push library (decided, option A): an established library**, adopted only after a written review
  in the B2 pull request of: maintenance (recent releases, open security issues, more than one
  maintainer or a known organisation behind it), licence (compatible with the platform's use, recorded),
  and supply chain (exact pinned version in the lockfile, no prerelease, peers checked, no install
  scripts unless reviewed, the package's dependency tree listed and audited, provenance or signature
  checked where the registry offers it). Version and peers are verified as §18 requires.
- Subscriptions live in `somnus_wellness` (ADR 0035). A 404 or 410 from a push service deletes that
  subscription. A failed send is not retried on another day.
- VAPID private key in Secret Manager (created by the owner, mounted by reference); the public key is
  served to the app by the service's config route.
- Permission is asked only after an explicit tap in the reminder settings, never on load.
- **iPhone:** push works only when the app is added to the Home Screen. On iOS in a browser tab, the
  settings show how to add it instead of asking for permission. Checked by hand (T9 checklist).
- **Schedule (decided, option A, corrected to B.4):** Cloud Scheduler, with its own identity, calls the
  edge route `/internal/v1/reminders/dispatch` **every 15 minutes to look for reminders that are due**;
  the edge verifies the token and relays to the wellness service, which stays invocable by the edge only
  (ADR 0034 §2). Each run sends only the reminders whose time has come and whose person has had none that
  local day. Reminder times are on a 15-minute grid, in the person's time zone (the countries of D12 span many time zones). This is
  a functional job, not a warm-up.

### 7. Service worker registration and the CSP

- The service worker is registered from the app's bundled code after load
  (`navigator.serviceWorker.register("/sw.js")`). **No inline script** in `index.html`; with
  `vite-plugin-pwa` (B.4), its automatic inline registration is switched off and its registration module
  is imported from code.
- No `eval`, `new Function`, string timers or injected `<style>` or `style="…"` markup, in the app or in
  the service worker. Styles are set through the CSSOM (React `style` props), which the policy allows.
- The rules are written against the app's current policy (`default-src 'none'; script-src 'self' blob:;
  connect-src 'self' …; manifest-src 'self'`, Report-Only today). `worker-src` is absent and falls back to
  `script-src 'self'`, which allows `/sw.js`; the PR that enforces the CSP must keep `'self'` for workers.
- **A CSP check per library** before it is adopted in B2 or later (vite-plugin-pwa and Workbox, `idb`,
  `@dnd-kit/core` and `@dnd-kit/sortable`, Motion, `d3-scale`, `d3-time`, the Temporal polyfill): the built
  bundle is scanned for `eval(`, `new Function` and string timers, and the library's feature runs in the
  enforced-mode E2E below. A library that needs `unsafe-inline` or `unsafe-eval` is not adopted: stop and
  ask (brief §4b).

## Tests that prove each rule

Every guard marked (M) is mutation-tested. Playwright runs in Chromium, WebKit and mobile emulation (T9).

| # | Rule | Test |
|---|---|---|
| 1 | Shell offline, data never in Cache Storage | E2E offline: the app opens, the week loads (UP-06) and an entry is logged. Cache Storage contains no `/v1/` URL (M: add a `/v1` runtime route and the test fails) |
| 2 | Local data encrypted, key non-extractable | Unit: `exportKey` on the stored key throws; every IndexedDB value outside ids, the local date and the help country choice is ciphertext, including the flag and Reto state (M: write one store in clear) |
| 3 | Sign-out and person change wipe | E2E: after sign-out, no Mi Sueño database and no key; with a non-empty outbox offline, the count is shown and nothing is wiped without confirmation; another person's sign-in wipes the first person's data |
| 4 | Idempotent sync | Integration: the same item twice gives one effect and `replayed`; a gap in `deviceSeq` is refused; an item below the high-water mark after its key was dropped gives `replayed` (M: skip the key check) |
| 5 | One write route; no kind in logs | Route table test: exactly one Mi Sueño write route. Log test: a flag change produces a request log line identical in shape to a diary write |
| 6 | Idempotency records hold no kind, payload or date | Schema test on that table (M: add a date column) |
| 7 | Receive position: per person, strictly increasing, never a date | Concurrency test: 50 parallel writes of one person get distinct, strictly increasing positions in commit order; another person's counter is untouched. Schema test: the position is an integer with no AUTO_INCREMENT and no date column is used for ordering (M: assign positions from a timestamp and a test with a skewed device clock fails) |
| 8 | Device order across offline queues | Integration: queue [set, entry, clear] → positions in that order, entry inside the freeze; [entry, set] → entry before the freeze and counted (ADR 0028); a replay keeps its first position |
| 9 | Two devices | Integration: A sets, B's queued entries after it fall inside the freeze; B offline across the pause syncs after the clear → after the clear (pins ADR 0028 §6 (b)) |
| 10 | Stale flag changes | Integration: a stale set is applied; a stale clear is refused and the flag stays set; following items of that queue fall inside the freeze (M: apply stale clears) |
| 11 | Pending sync | Unit and E2E offline: a locally computed day shows as "pending sync" and is not in the progress count; a badge never shows before the service confirms it, even when local days reach the target (M: show the badge from the local count). One test per case P1 to P10: for P1 to P3 the day stays pending across restarts and is retried until confirmed (M: drop the item after N failures, or on a 5xx); for P4 to P9 no screen ever showed the day as counted, and no message or failure wording appears (a scan of the rendered text) |
| 12 | At most one reminder a day, no health data | Integration: 96 dispatch runs (every 15 minutes) over one local day send at most one reminder per person; two runs at the same due time send once (M: drop the last-sent-date check); a person with two devices gets one reminder with one topic. Payload test: the payload is exactly the message key schema; a scan of the reminder text in four locales finds no number and no field of person data (M: add a field to the payload). Architecture: Retos imports no push module (ADR 0028 rule 7) |
| 13 | Dead subscriptions removed | Integration with a fake push service: 410 deletes the subscription |
| 14 | Permission only on a tap; iPhone | E2E: no permission prompt on load. Manual iPhone checklist: Home Screen install, permission, reminder received, tap opens the diary |
| 15 | No inline script; CSP holds in both modes | Build test: `index.html` has no inline `<script>`. E2E with a `securitypolicyviolation` listener under the current Report-Only header: zero violations. **E2E in enforced mode:** the same suite with the policy sent as `Content-Security-Policy` (enforcing): service worker registers, offline works, push subscription works, drag and the calendar render, zero violations (M: add an inline registration script and the enforced test fails) |
| 16 | CSP check per library | Bundle scan in CI fails on `eval(` or `new Function` in app or service-worker output |
| 17 | Library review | The B2 pull request that adds the Web Push library contains the written review (maintenance, licence, supply chain); the lockfile pins an exact non-prerelease version (CI check on prerelease tags) |
| 18 | P8 caught by the shared fixtures, never by logging | CI runs the device and the service evaluators against the same fixtures in `docs/product/mi-sueno/retos/conformance/` (M: change one evaluator and CI fails). Log and event test: a sync with every case P1 to P10 produces no log line, event or counter that names a pending day or a person |

## Conflicts with ADR 0028 and earlier decisions, and how each is closed

1. **ADR 0028 §6 "a counter per person on log entries":** this ADR numbers every write (also flag and Reto
   writes). That is a superset; "the highest position at the clear" is the clear's own position (section 4).
2. **ADR 0028 §6 "each device's queue is applied in the order the device wrote it":** guaranteed by
   `deviceSeq` with gaps refused (section 2).
3. **ADR 0028 §6 [entry, set flag] counted:** requires the entry to be evaluated before the freeze; closed
   by "the effect of a write depends only on smaller positions" and evaluation in the storing transaction.
4. **ADR 0028 §5 left open whether the local flag and Reto state use the non-exportable key:** decided
   here: yes, every Mi Sueño record (section 3).
5. **ADR 0028 §4 "the service keeps the keys it has processed":** kept for the last 1,000 items per
   device, with the `deviceSeq` high-water mark covering older replays.
6. **ADR 0028 §6 says a flag change "keeps its place in the queue"; this ADR refuses a stale clear:** the
   place is kept, but a stale clear may be refused; the safe side is to stay paused (decided).
7. **ADR 0028 §2 and §5 "the device computes progress so the person sees it at once":** shown as "pending
   sync" and never counted or rewarded before the service confirms (section 5; ADR 0028 updated).
8. **§12 "UUIDv7 everywhere" against "no therapy date":** UUIDv7 carries a time, so idempotency keys and
   device ids are UUIDv4; they are not entity ids exposed across services.
9. **"Never add warm-up mechanisms" against a 15-minute schedule:** the schedule is functional (it sends
   reminders), not a warm-up.
10. **B.4 "invoker permission for edge only" against the scheduler calling the wellness service:** the
    scheduler calls the edge, which relays (corrected 2026-12-12 to match the Addendum, T12).
11. **§5.7 notifications in the worker:** push is sent by the wellness service (ADR 0034, conflict 3).
12. **CSP Report-Only today, enforced later:** no rule relies on enforcement; test 15 runs in both modes.

## Decided open points (Orlando, 2026-12-12)

- Device key: option A, local non-exportable key only. Stale flag change: option A, stale set applied and
  stale clear refused. Schedule: option A, every 15 minutes (through the edge, B.4). Web Push: option A, an
  established library after the review in section 6. Pending days: option A (section 5), with the
  device and service evaluators checked against the same fixtures in CI.

## Open points for Orlando

None in this ADR.

## Consequences

- The outbox, the device key and the receive position are built in B2, before the diary (B3), because
  ADR 0028 depends on them.
- Mi Sueño works offline from the start, with one write route and no data in Cache Storage.
- Progress and badges never run ahead of the service; offline, the person sees pending days, not counted ones.
- Unsynced writes are lost if the person confirms sign-out offline, if another person signs in on the
  device, or if Safari clears storage after 7 days without use outside the Home Screen.
- Push depends on browser makers' push services, which see the endpoint and the time, never the content.
- WebKit and mobile emulation join CI; the iPhone checklist is manual.
