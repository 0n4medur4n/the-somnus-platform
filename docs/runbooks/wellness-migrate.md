# Runbook: wellness migrations (one-time Cloud Run Job)

ADR 0034 §3. The `somnus_wellness` migrations run as a Cloud Run Job from the
service's own image, before the revision that needs them. The pipeline
(`deploy.yml`) never runs migrations. The owner creates the Job by hand, runs it
once, reads the log and deletes it.

The image entry point is `node dist/migrate.js`
(`services/somnus-wellness-service/src/migrate.ts`):

- It applies migrations **up only**. The image contains no down migration.
- It refuses to start unless the DSN names exactly `somnus_wellness`, and
  outside development and test it also needs `WELLNESS_DB_SSL=true`.
- It prints migration names and counts only, never the DSN, user, host or
  password. On a failure it prints the error class and driver code.
- Re-running is a no-op. Any failure exits non-zero.

## Before

1. The TiDB database `somnus_wellness` and its own user exist. The user's
   grants are on `somnus_wellness.*` only (see the service README).
2. Secret `wellness-db-url` has a version holding the DSN.
3. The Terraform for the service is applied. It creates service account
   `somnus-wellness` and its access to `wellness-db-url`.
4. The image you will deploy is in Artifact Registry. Use the full commit SHA
   CI published for it, and use the same SHA for this Job and for the deploy.

## Steps (PowerShell 5.1)

Use your own account. It must be able to act as `somnus-wellness`.

```powershell
$project = "the-somnus"
$region  = "europe-west3"
$sha     = "<full commit SHA published by CI>"
$image   = "europe-west3-docker.pkg.dev/the-somnus/somnus/somnus-wellness-service:$sha"

# 1. The image exists.
gcloud artifacts docker images describe $image "--project=$project"

# 2. Create the Job. Nothing runs yet.
gcloud run jobs create somnus-wellness-migrate `
  "--image=$image" `
  "--region=$region" `
  "--project=$project" `
  "--service-account=somnus-wellness@the-somnus.iam.gserviceaccount.com" `
  "--set-secrets=WELLNESS_DATABASE_URL=wellness-db-url:latest" `
  "--set-env-vars=WELLNESS_DB_SSL=true,NODE_ENV=production" `
  "--command=node" `
  "--args=dist/migrate.js" `
  "--tasks=1" `
  "--max-retries=0" `
  "--task-timeout=600s"

# 3. Run it once and wait. A non-zero $LASTEXITCODE means the execution failed.
gcloud run jobs execute somnus-wellness-migrate "--region=$region" "--project=$project" --wait
$LASTEXITCODE

# 4. Read the log. If the filter is refused, use the Job's Logs tab in the console.
gcloud logging read "resource.type=cloud_run_job AND resource.labels.job_name=somnus-wellness-migrate" `
  "--project=$project" "--freshness=1h" "--limit=50" "--format=value(textPayload)"

# 5. Delete the Job.
gcloud run jobs delete somnus-wellness-migrate "--region=$region" "--project=$project" --quiet
```

## What the log should say

The first run on an empty database prints:

```
[migrate] somnus_wellness: 2 migrations in the image, 0 already applied
[migrate] applied 0000_init
[migrate] applied 0001_sync_core
[migrate] done: 2 applied now, 2 of 2 applied
```

A second run prints `nothing to apply; 2 of 2 applied`.

The numbers grow as later images add migrations.

A failure prints one `[migrate] refused: …` or `[migrate] failed: …` line and
the execution fails. The usual codes:

- `ER_ACCESS_DENIED_ERROR`: the user or password in the secret is wrong.
- `ER_DBACCESS_DENIED_ERROR` or `ER_TABLEACCESS_DENIED_ERROR`: the user's
  grants are missing.
- `ECONNREFUSED`, `ETIMEDOUT` or `ENOTFOUND`: the host or port is wrong.
- `HANDSHAKE_SSL_ERROR`: the server's TLS certificate could not be verified.
- `must name the database somnus_wellness`: the DSN names another database.

Fix the cause, then run step 3 again. Re-running is safe.

## Order

1. Run this Job **before** the first deploy of `somnus-wellness-service`.
2. Run it again before any later deploy whose image adds a migration.
3. The deploy itself is the manual dispatch of `deploy.yml`, with the same SHA.

Nothing reverses a migration from the image. The down files stay in the
repository, for local development only.
