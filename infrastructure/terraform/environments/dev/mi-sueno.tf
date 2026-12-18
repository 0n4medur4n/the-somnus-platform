# Mi Sueño: the wellness service (ADR 0034), B2 Terraform only (owner decision
# C10: only what B2 uses; no scheduler, no KMS key, no VAPID secret yet).
#
# Everything in this file is new. Nothing here changes an existing resource,
# so a plan targeted at these addresses shows additions only (ADR 0034 §8,
# test 9). The edge variables that point at this service are a separate change
# to module.run_edge_api in main.tf, planned and applied after this one (C11).
#
# Order the owner follows (nothing here runs anything in TiDB or writes a
# secret value):
#   1. By hand: the TiDB database `somnus_wellness` and its own user, with
#      grants on `somnus_wellness.*` only (ADR 0034 §3, test 3).
#   2. By hand: the two secrets below, AUTOMATIC replication, each with one
#      version. `mi-sueno-test-accounts` starts as the literal `off` (C8, C9):
#      Mi Sueño stays off for everyone. Real ids are never committed.
#   3. This file: plan with -target, review, apply the saved plan.

# --- Secrets: created by hand, read here (ADR 0034 §3) ---
#
# Like every secret this project uses (see the secrets note in main.tf): the
# owner creates them, Terraform only grants read on them, and nothing about
# their value reaches code, tfvars or state. `data` fails the plan loudly if a
# secret does not exist yet, which is the right order: the secret first, then
# the service that mounts it. Cloud Run also refuses a revision whose mounted
# secret has no version, so each needs its first version before the apply.
data "google_secret_manager_secret" "wellness_db_url" {
  project   = var.project_id
  secret_id = "wellness-db-url"
}

data "google_secret_manager_secret" "mi_sueno_test_accounts" {
  project   = var.project_id
  secret_id = "mi-sueno-test-accounts"
}

# --- Service account: logs, metrics and traces, and the two secrets above ---
#
# The baseline every runtime has, nothing more. No Cloud Storage role
# (ADR 0035), no Firestore, no Vertex AI and no AI secret (ADR 0034 test 6), no
# Cloud Tasks or Pub/Sub (the D1 wall, ADR 0034 §5). B4 adds the KMS key and
# the VAPID secret, each in its own plan.
module "sa_wellness" {
  source        = "../../modules/service-account"
  project_id    = var.project_id
  account_id    = "somnus-wellness"
  display_name  = "somnus-wellness-service runtime"
  description   = "Mi Sueño (ADR 0034): its own database somnus_wellness only. Invoked by somnus-edge-api alone; calls no other service."
  project_roles = local.baseline_roles

  depends_on = [module.project_apis_backend]
}

# The DSN: the wellness service alone reads it.
resource "google_secret_manager_secret_iam_member" "wellness_db_url" {
  project   = var.project_id
  secret_id = data.google_secret_manager_secret.wellness_db_url.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_wellness.member
}

# The test-account list: read by both, because both check it (ADR 0034 §8):
# the edge answers 404 to anyone not listed, and the wellness service refuses
# them again.
resource "google_secret_manager_secret_iam_member" "wellness_test_accounts" {
  project   = var.project_id
  secret_id = data.google_secret_manager_secret.mi_sueno_test_accounts.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_wellness.member
}

resource "google_secret_manager_secret_iam_member" "edge_test_accounts" {
  project   = var.project_id
  secret_id = data.google_secret_manager_secret.mi_sueno_test_accounts.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_edge_api.member
}

# --- The Cloud Run service ---
#
# Starts on the module's public placeholder image, like the other five did, and
# Terraform ignores the image from then on: the first real image arrives with a
# manual deploy.yml run (ADR 0030), which tags it with the commit SHA. The
# placeholder answers 200 on every path, so the startup probe passes on it too.
module "run_wellness" {
  source                = "../../modules/cloud-run-service"
  project_id            = var.project_id
  region                = var.region
  service_name          = "somnus-wellness-service"
  service_account_email = module.sa_wellness.email
  public                = false
  # The same deliberate, temporary exception as every backend (see run_identity):
  # the edge reaches this service over its run.app URL with no VPC routing, and
  # `INTERNAL_ONLY` would reject that before IAM is consulted. IAM gates it:
  # `public` is false, so allUsers gets nothing, and only the edge's account holds
  # run.invoker (module.iam_wellness). ADR 0034 §2.
  ingress = "INGRESS_TRAFFIC_ALL"
  # Liveness only. /health/ready pings the database: as a startup probe it would
  # tie every cold start to TiDB (owner ruling on PR 3, 2026-12-15).
  startup_probe_path = "/health/live"
  # A 60 s budget: 12 attempts, 5 s apart, 3 s each, no initial delay. This is
  # the first HTTP startup probe in the project (the other five services keep
  # Cloud Run's default TCP probe, up to 240 s). The module's old fixed probe
  # gave about 9 s, and the first real image (revision 00002) failed it with no
  # application log line: its real cold start is longer than that.
  startup_probe_period_seconds    = 5
  startup_probe_failure_threshold = 12
  startup_probe_timeout_seconds   = 3
  env_vars = {
    LOG_LEVEL  = "info"
    LOG_FORMAT = "json"
    NODE_ENV   = "production"
    # Required outside development and test; the service refuses to start
    # without it. SERVICE_NAME is not set: the service fixes its own name.
    WELLNESS_DB_SSL = "true"
  }
  secret_env_vars = {
    WELLNESS_DATABASE_URL  = { secret_id = "wellness-db-url", version = "latest" }
    MI_SUENO_TEST_ACCOUNTS = { secret_id = "mi-sueno-test-accounts", version = "latest" }
  }
  labels = { app = "somnus", service = "wellness", env = var.env }

  # Cloud Run resolves `value_source` when it creates a revision: the read access
  # must exist first, or the revision fails to come up.
  depends_on = [
    module.project_apis_backend,
    google_secret_manager_secret_iam_member.wellness_db_url,
    google_secret_manager_secret_iam_member.wellness_test_accounts,
  ]
}

# --- Only the edge may invoke it (ADR 0034 §2, test 1) ---
#
# One member, and it stays one: no allUsers, no scheduler, no other service.
# scripts/check-terraform-least-privilege.mjs fails CI on anything else.
module "iam_wellness" {
  source          = "../../modules/cloud-run-iam"
  project_id      = var.project_id
  region          = var.region
  service_name    = module.run_wellness.service_name
  invoker_members = [module.sa_edge_api.member]
}

# --- The CI deployer may publish revisions of it (ADR 0030, ci-cloud-run.tf) ---
#
# The same two grants each of the other five services has, as resources of their
# own rather than new keys in ci-cloud-run.tf's for_each: they stay new
# resources, and a targeted plan names them without an index. Neither gives the
# deployer anything on another service or account.
resource "google_cloud_run_v2_service_iam_member" "ci_run_deployer_wellness" {
  project  = var.project_id
  location = var.region
  name     = module.run_wellness.service_name
  role     = "roles/run.developer"
  member   = module.sa_ci_run_deployer.member
}

resource "google_service_account_iam_member" "ci_run_deployer_actas_wellness" {
  service_account_id = module.sa_wellness.name
  role               = "roles/iam.serviceAccountUser"
  member             = module.sa_ci_run_deployer.member
}
