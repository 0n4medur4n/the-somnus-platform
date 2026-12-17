# Runbook: TiDB compatibility check for Mi Sueño (scratch cluster)

A manual check, run by the owner, of how Mi Sueño's database code behaves on
TiDB. It runs only against an **empty, throwaway TiDB Cloud Starter cluster**,
never against the platform's cluster. No CI job runs it.

It has two halves, one per service, and both use the same guard
(`services/somnus-wellness-service/test/tidb-scratch/scratch-guard.ts`):

| Check | What it proves | Where |
|---|---|---|
| A | Facts: `VERSION()`, `@@tidb_txn_mode` (must be `pessimistic`), charset and collation | wellness, TiDB only |
| B | `node dist/migrate.js` code, production settings, TLS on: every migration, then a no-op | wellness |
| C | `utf8mb4_bin` keys: ids that differ only by case are two rows, a repeat is error 1062 | wellness |
| D | 20 parallel syncs for one person and 20 with one idempotency key: no 1213, 9007, 8022 or lock error, no gap, one effect; erase twice | wellness |
| F | The readiness probe's query | wellness |
| E | Consent 0007: the check at 0006 answers empty (not an error), up, no-op, down accepted, down refused while in use | identity |

B to F also run in CI on the loopback MySQL 8.4, which proves the checks'
logic. Only the TiDB run says how TiDB behaves.

## The guard

The check refuses to start unless all of these hold:

1. `SOMNUS_TIDB_SCRATCH_CHECK` is exactly `1`.
2. The DSN comes from `TIDB_SCRATCH_URL` only. It is an admin DSN with no
   database name and no `?options`. No service variable is ever read.
3. TLS is always on and verified, and the host is not loopback.
   `TIDB_SCRATCH_CONFIRM_HOST` must equal the host exactly.
4. The check runs `SHOW DATABASES` first. If any database starts with
   `somnus_`, it refuses. It creates only `somnus_wellness` and
   `somnus_consent_scratch`, and drops them at the end, even when a check fails.
5. `VERSION()` must contain `TiDB`, and the session must be encrypted.

The output has pass/fail lines and non-secret facts only. It never shows the
DSN, host, user or password. A database error shows its class and code only.

## 1. Create the scratch cluster

1. In the TiDB Cloud console, use **Create Cluster**, choose **Starter**, and
   pick the same region as the platform's cluster (`eu-central-1`).
2. Name it `somnus-scratch-<date>`.
3. When it is ready, open **Connect** and choose the public endpoint. Use
   **Generate Password**.
4. Note the host, the port (4000) and the user (`<prefix>.root`). Keep the
   password only in the next step's prompt. Do not paste it anywhere else.

Use a new cluster each time. Do not create any database in it.

## 2. Set the DSN without showing the password (PowerShell 5.1)

In a new PowerShell window:

```powershell
$scratchUser = Read-Host "Scratch user (prefix.root)"
$scratchHost = Read-Host "Scratch host"
$secure = Read-Host "Scratch password" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  $env:TIDB_SCRATCH_URL = "mysql://" + [uri]::EscapeDataString($scratchUser) + ":" + [uri]::EscapeDataString($plain) + "@" + $scratchHost + ":4000"
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  Remove-Variable plain, secure, bstr -ErrorAction SilentlyContinue
}
Remove-Variable scratchUser, scratchHost
```

What you type at a `Read-Host` prompt is not saved to the command history.
The password prompt shows `*` only.

## 3. Opt in and confirm the host

Type the host yourself, exactly as in step 2:

```powershell
$env:TIDB_SCRATCH_CONFIRM_HOST = Read-Host "Type the scratch host again"
$env:SOMNUS_TIDB_SCRATCH_CHECK = "1"
```

## 4. Run the check from a fresh worktree

```powershell
cd "C:\Users\becr3\Desktop\Be Creative\The Somnus"
git fetch origin
git worktree add wt\tidb-run origin/main
cd wt\tidb-run
pnpm install --frozen-lockfile
pnpm --if-present -r --filter "./packages/*" run build
pnpm --filter @somnus/wellness-service test:tidb-scratch
pnpm --filter @somnus/identity-service test:tidb-scratch
```

Before this PR is merged, use `origin/feat/mi-sueno-tidb-check` in place of
`origin/main`.

Run the two halves in that order. Each half refuses to start if a `somnus_`
database is still there, so a half that was interrupted blocks the next run.
In that case, delete the cluster and start again from step 1.

## 5. Read the output

Each half ends with `Tests N passed` and a `[cleanup] ... dropped` line. The
lines between them:

```
[fact] VERSION(): 8.0.11-TiDB-v...
[fact] @@tidb_txn_mode: pessimistic
[fact] @@character_set_database: utf8mb4
[fact] @@collation_database: utf8mb4_bin
[migrate] somnus_wellness: 2 migrations in the image, 0 already applied
[migrate] applied 0000_init
...
[fact] parallel transactions: 20 + 20, errors: 0
[fact] somnus_consent_scratch: utf8mb4 / ...
[consent] 0000 to 0006 applied; the four ENUMs have 6 values
[consent] at 0006, check(wellness_data_processing): empty result, no error
[consent] 0007 up: the four ENUMs have 7 values; a second up is a no-op
[consent] 0007 down with no row using the value: accepted, ENUMs back to 6 values
[consent] 0007 up again (after removing its Drizzle journal row): 7 values
[consent] 0007 down while a receipt uses the value: refused (ER_DUP_ENTRY, guard table), nothing changed
```

A failed check is marked with `×` and shows either the expected and actual
values, or `database error: <class> (<code> <number>)`. Differences to watch
for on TiDB:

- **A:** if `@@tidb_txn_mode` is not `pessimistic`, D can fail with 9007
  (write conflict), and the receive order is not safe. Do not go live like
  that.
- **D:** 1213 (deadlock), 9007 (write conflict), 8022 (transaction retry
  error) or 1205 (lock wait timeout) means the write path needs work on TiDB.
- **E:** if the down's `ALTER ... MODIFY COLUMN` fails (for example with 8200,
  unsupported modify column), shrinking the ENUM does not work on this TiDB
  version. Then 0007's down path is not usable live.
- **E, the refused down:** in a duplicate-entry error, TiDB Cloud shows the
  value as `'?'` (`Duplicate entry '?' for key ...`), so the reason the guard
  inserts (for example `a consent receipt uses wellness_data_processing`) is
  not in the message, as it is on MySQL. The check therefore recognises the
  refusal by its effect: error code `ER_DUP_ENTRY`, the guard table
  `__down_0007_guard` still there (it is dropped only when every guard
  passes, so the refusal came from a guard), and the four ENUMs unchanged.
  On TiDB the error does not say which reason stopped the down. Whenever
  this down is refused on TiDB, look at the rows by hand to know that:
  which of `consent_receipts`,
  `legal_documents` and `consent_audit_events` has a row with
  `purpose_key = 'wellness_data_processing'`.
- **A refusal** starts with `TiDB scratch check refused:` and names the rule.
  Nothing was created.

Copy the lines between the first `[fact]` and the last `[cleanup]` into the
PR or the decision record. They contain no secret.

## 6. Delete the cluster and clear the variables

1. In the TiDB Cloud console, open the scratch cluster's settings and use
   **Delete**.
2. Then, in the same PowerShell window:

```powershell
Remove-Item Env:TIDB_SCRATCH_URL, Env:TIDB_SCRATCH_CONFIRM_HOST, Env:SOMNUS_TIDB_SCRATCH_CHECK
cd "C:\Users\becr3\Desktop\Be Creative\The Somnus"
git worktree remove wt\tidb-run
```

Close the PowerShell window. The variables existed only in that window.
