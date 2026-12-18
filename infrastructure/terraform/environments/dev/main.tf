# The Somnus -- dev environment (build plan §20 Phase 5, Checkpoint 5.1).
#
# One GCP project, var.project_id ("the-somnus"), holds the whole environment:
# Cloud Run, Artifact Registry, Secret Manager, Firestore, and -- since
# 2026-10-05 (ADR 0017) -- Firebase Authentication and the three Hosting sites
# (firebase-consolidation.tf). Dev used to split Firebase into a second project,
# "the-somnuss"; that project is no longer managed here (see the `removed`
# blocks below) and can be deleted.
#
# What this creates: project APIs (on both projects), one Artifact
# Registry repo, one least-privilege service account per Cloud Run
# service, the five Cloud Run service shells (bootstrap placeholder
# image -- see the cloud-run-service module), invoker IAM so only
# somnus-edge-api can reach the four private services, the reports
# Cloud Storage bucket, Firebase Hosting sites for both frontends, a
# budget alert per project, and one baseline monitoring alert.
#
# What this deliberately does NOT create yet, and why: concrete Secret
# Manager secrets, Cloud Tasks queues, Pub/Sub topics, and Cloud
# Scheduler jobs. The reusable modules exist (per the checkpoint's
# module list) but nothing calls them here -- no service reads a
# secret, enqueues a task, or exposes the endpoint a scheduled job
# would call yet. Wiring concrete instances now would mean guessing at
# names/config for features that land in Phases 6, 7, 11, and 12.

locals {
  backend_apis = [
    "run.googleapis.com",
    "artifactregistry.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "secretmanager.googleapis.com",
    "cloudtasks.googleapis.com",
    "pubsub.googleapis.com",
    "cloudscheduler.googleapis.com",
    "storage.googleapis.com",
    "bigquery.googleapis.com",
    "billingbudgets.googleapis.com",
    "cloudtrace.googleapis.com",
    "monitoring.googleapis.com",
    "logging.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "serviceusage.googleapis.com",
    # Reading Drive documents aloud (owner decision 2026-11-02, ADR 0019).
    "texttospeech.googleapis.com",
    # Proofreading Drive documents with Gemini on Vertex AI, in the EU (owner
    # decision 2026-11-02, ADR 0019): called by the report service alone.
    "aiplatform.googleapis.com",
    # Also needed on the backend project: with user_project_override,
    # every API call (even ones targeting firebase_project_id) is
    # quota-billed against project_id, and Google checks enablement
    # against *that* project, not the resource's own project, for
    # several Firebase Management/Hosting API calls. All of
    # local.firebase_apis is duplicated here for that reason.
    "firebase.googleapis.com",
    "firebasehosting.googleapis.com",
    "identitytoolkit.googleapis.com",
    "firestore.googleapis.com",
  ]

  # Baseline runtime permissions every Cloud Run service account needs
  # (write its own logs/metrics/traces). Anything beyond this is added
  # per-service, per-resource (e.g. secretmanager.secretAccessor scoped
  # to one secret) as the phase that needs it lands -- never a broad
  # project-level grant "just in case".
  baseline_roles = [
    "roles/logging.logWriter",
    "roles/monitoring.metricWriter",
    "roles/cloudtrace.agent",
  ]

  # 30 days. Soft delete, not versioning: a deleted or overwritten object
  # stays recoverable, and only if it is deleted after this takes effect.
  # ADR 0019 said a deletion is final; this is a recovery window, and the
  # ADR is amended in a separate docs change.
  object_recovery_seconds = 2592000
}

module "project_apis_backend" {
  source     = "../../modules/project-apis"
  project_id = var.project_id
  apis       = local.backend_apis
}

module "artifact_registry" {
  source     = "../../modules/artifact-registry"
  project_id = var.project_id
  region     = var.region

  depends_on = [module.project_apis_backend]
}

# --- Service accounts (one per Cloud Run service, least privilege) ---

module "sa_edge_api" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "somnus-edge-api"
  display_name = "somnus-edge-api runtime"
  description  = "Public BFF: Firebase token verification, session cookies, composition. No TiDB connection (build plan §5.3)."
  # `datastore.user` reads and writes documents and nothing else -- not
  # `datastore.owner`, which could drop indexes or the database. edge-api is the
  # only service that touches Firestore (build plan §9: session lookup state), so
  # it is the only account that gets this.
  project_roles = concat(local.baseline_roles, ["roles/datastore.user"])

  depends_on = [module.project_apis_backend]
}

module "sa_identity" {
  source        = "../../modules/service-account"
  project_id    = var.project_id
  account_id    = "somnus-identity"
  display_name  = "somnus-identity-service runtime"
  description   = "Users, orgs, roles, authorization, and the isolated Consent module (build plan §5.4)."
  project_roles = local.baseline_roles

  depends_on = [module.project_apis_backend]
}

module "sa_morpheo" {
  source        = "../../modules/service-account"
  project_id    = var.project_id
  account_id    = "somnus-morpheo"
  display_name  = "morpheo-service runtime"
  description   = "Assessment definitions, deterministic scoring, safety/orientation rules (build plan §5.5)."
  project_roles = local.baseline_roles

  depends_on = [module.project_apis_backend]
}

module "sa_report" {
  source        = "../../modules/service-account"
  project_id    = var.project_id
  account_id    = "somnus-report"
  display_name  = "somnus-report-service runtime"
  description   = "Report rendering (HTML/PDF via WeasyPrint), controlled AI wording (build plan §5.6)."
  project_roles = local.baseline_roles

  depends_on = [module.project_apis_backend]
}

module "sa_scheduler" {
  source       = "../../modules/service-account"
  project_id   = var.project_id
  account_id   = "somnus-scheduler"
  display_name = "Cloud Scheduler -> somnus-worker jobs"
  description  = "Identity of the scheduled retention jobs. Holds run.invoker on somnus-worker and nothing else."

  depends_on = [module.project_apis_backend]
}

module "sa_worker" {
  source        = "../../modules/service-account"
  project_id    = var.project_id
  account_id    = "somnus-worker"
  display_name  = "somnus-worker runtime"
  description   = "Isolated Notification (Brevo/Cloud Tasks) and Audit modules, scheduled cleanup jobs (build plan §5.7)."
  project_roles = local.baseline_roles

  depends_on = [module.project_apis_backend]
}

# --- Cloud Run services ---
# All five start on the public placeholder image (see cloud-run-service
# variable "image"): no image has ever been pushed to Artifact Registry
# yet (build plan Phase 13.3 is where CI/CD starts doing that), and
# Cloud Run requires an image that exists at apply time.

module "run_edge_api" {
  source                = "../../modules/cloud-run-service"
  project_id            = var.project_id
  region                = var.region
  service_name          = "somnus-edge-api"
  service_account_email = module.sa_edge_api.email
  public                = true
  # The IP-to-place database for the emergency numbers (ADR 0033) is about
  # 125 MB in memory once the first interview loads it, plus the file cache:
  # the edge measured 82% of 512 MiB with it. 1 GiB leaves room under load.
  memory = "1Gi"
  env_vars = {
    LOG_LEVEL          = "info"
    LOG_FORMAT         = "json"
    NODE_ENV           = "production"
    SERVICE_NAME       = "somnus-edge-api"
    INTERNAL_AUTH_MODE = "gcp"
    # Authentication lives in this project (ADR 0017). During the move it was
    # "the-somnuss,${var.project_id}"; edge-api still accepts a list.
    FIREBASE_PROJECT_ID = var.project_id
    COOKIE_SECURE       = "true"
    # Lax: the SPAs reach this API on their own origin through Firebase Hosting
    # (/v1/** rewrite), so the session cookie is first-party and never needs
    # SameSite=None.
    COOKIE_SAMESITE   = "lax"
    MORPHEO_BASE_URL  = "https://morpheo-service-lx3fvb5r5q-ey.a.run.app"
    IDENTITY_BASE_URL = "https://somnus-identity-service-lx3fvb5r5q-ey.a.run.app"
    REPORT_BASE_URL   = "https://somnus-report-service-lx3fvb5r5q-ey.a.run.app"
    # The SPAs call this API on their own origin (Hosting rewrites /v1/**), so
    # their requests are not cross-origin and CORS does not apply to them. Only
    # the two real origins are listed, for any direct caller.
    CORS_ORIGINS = "https://app.thesomnus.com,https://console.thesomnus.com"
    # Auth lives in the Firebase project; Firestore lives here. Two separate
    # variables so the Firestore client cannot silently follow the Auth project
    # id again -- which is what pointed session writes at a project with no
    # database in it.
    FIRESTORE_PROJECT_ID = var.project_id
    # Sign-in links are emailed by The Somnus (worker + Brevo), not by Firebase:
    # the link lands here directly, carrying only the one-time code.
    SIGN_IN_CALLBACK_URL         = "https://app.thesomnus.com/auth/callback"
    SIGN_IN_CONSOLE_CALLBACK_URL = "https://console.thesomnus.com/auth/callback"
    WORKER_BASE_URL              = "https://somnus-worker-lx3fvb5r5q-ey.a.run.app"
    # Emails are queued, not sent inline (see "Notification queue" below).
    NOTIFICATIONS_QUEUE        = module.notifications_queue.queue_id
    NOTIFICATIONS_TASK_INVOKER = module.sa_edge_api.email
    # Private bucket for profile photos; edge-api is its only reader/writer.
    PROFILE_PHOTOS_BUCKET = module.profile_photos_bucket.bucket_name
    # Mi Sueño (ADR 0034 §2): the wellness service, called with an OIDC token whose
    # audience is its URL. A literal like the other backends' URLs, not
    # module.run_wellness.url: a plan targeted at this module then stays on this
    # module alone (C11). Mi Sueño stays off unless both are set and
    # MI_SUENO_TEST_ACCOUNTS holds a well-formed list.
    WELLNESS_BASE_URL = "https://somnus-wellness-service-lx3fvb5r5q-ey.a.run.app"
    WELLNESS_AUDIENCE = "https://somnus-wellness-service-lx3fvb5r5q-ey.a.run.app"
  }
  secret_env_vars = {
    COOKIE_SECRET = { secret_id = "edge-cookie-secret", version = "latest" }
    # The test-account list (ADR 0034 §8, C8): created by hand, `off` until the
    # owner lists test accounts. Never committed. Read access: mi-sueno.tf.
    MI_SUENO_TEST_ACCOUNTS = { secret_id = "mi-sueno-test-accounts", version = "latest" }
  }
  labels = { app = "somnus", service = "edge-api", env = var.env }

  # The read access to the list must exist before a revision that mounts it.
  depends_on = [
    module.project_apis_backend,
    google_secret_manager_secret_iam_member.edge_test_accounts,
  ]
}

module "run_identity" {
  source                = "../../modules/cloud-run-service"
  project_id            = var.project_id
  region                = var.region
  service_name          = "somnus-identity-service"
  service_account_email = module.sa_identity.email
  public                = false
  # ADR 0008 wants this service private, and it is not, deliberately and
  # temporarily. `INTERNAL_ONLY` would block somnus-edge-api, which reaches this
  # service over its run.app URL with no VPC routing: Cloud Run is not a source
  # Google counts as internal ingress, and the rejection happens before the
  # `run.invoker` binding edge-api holds is ever consulted (verified against
  # Google's ingress documentation, 2026-09-17; the live services had already
  # been flipped to ALL out of band, which is most likely why).
  #
  # So this declares what is running rather than proposing an outage. ADR 0008's
  # intent is UNMET and needs a real connectivity decision -- Direct VPC egress
  # on edge-api, or an internal Application Load Balancer -- which is an
  # architecture change, not a flag.
  #
  # IAM is unaffected: `public` stays false, so allUsers gets nothing and only
  # edge-api's service account can invoke this.
  ingress = "INGRESS_TRAFFIC_ALL"
  env_vars = {
    LOG_LEVEL      = "info"
    LOG_FORMAT     = "json"
    NODE_ENV       = "production"
    SERVICE_NAME   = "somnus-identity-service"
    DB_SSL         = "true"
    CONSENT_DB_SSL = "true"
    # ADR 0027 decision 5. The values must be exactly these because identity
    # refuses anything else. They are read when a ceremony runs, not at boot.
    # The three optional WebAuthn variables are deliberately not set.
    # CONSOLE_REQUIRE_PASSKEY is not set and stays off.
    WEBAUTHN_RP_ID  = "console.thesomnus.com"
    WEBAUTHN_ORIGIN = "https://console.thesomnus.com"
  }
  secret_env_vars = {
    DATABASE_URL         = { secret_id = "identity-db-url", version = "latest" }
    CONSENT_DATABASE_URL = { secret_id = "consent-db-url", version = "latest" }
  }
  labels = { app = "somnus", service = "identity", env = var.env }

  depends_on = [module.project_apis_backend]
}

module "run_morpheo" {
  source                = "../../modules/cloud-run-service"
  project_id            = var.project_id
  region                = var.region
  service_name          = "morpheo-service"
  service_account_email = module.sa_morpheo.email
  public                = false
  # ADR 0008 wants this service private, and it is not, deliberately and
  # temporarily. `INTERNAL_ONLY` would block somnus-edge-api, which reaches this
  # service over its run.app URL with no VPC routing: Cloud Run is not a source
  # Google counts as internal ingress, and the rejection happens before the
  # `run.invoker` binding edge-api holds is ever consulted (verified against
  # Google's ingress documentation, 2026-09-17; the live services had already
  # been flipped to ALL out of band, which is most likely why).
  #
  # So this declares what is running rather than proposing an outage. ADR 0008's
  # intent is UNMET and needs a real connectivity decision -- Direct VPC egress
  # on edge-api, or an internal Application Load Balancer -- which is an
  # architecture change, not a flag.
  #
  # IAM is unaffected: `public` stays false, so allUsers gets nothing and only
  # edge-api's service account can invoke this.
  ingress = "INGRESS_TRAFFIC_ALL"
  # The AI of v0.2 p. 14 loads spaCy's Spanish model (es_core_news_md) on the
  # first free text: a few hundred MB on top of the service, so 1 GiB.
  memory = "1Gi"
  env_vars = {
    ENV          = "production"
    LOG_LEVEL    = "info"
    LOG_FORMAT   = "json"
    SERVICE_NAME = "morpheo-service"
    # The interview in Spanish, Catalan, English and French (owner decision
    # 2026-11-21; ADR 0020, amendment of 21/11/2026). Each language is loaded
    # and checked at startup; taking one out of this list holds new interviews
    # asked in it in Spanish, with no redeploy of the image.
    FUNNEL_LOCALES = "es,ca,en,fr"
    # The AI of v0.2 p. 14 is always on, in every language (ADR 0031, owner
    # decision 2026-11-25): set here, not left to a code default.
    AI_EXTRACTION_ENABLED = "true"
    # The one-page report (ADR 0022). It also feeds Z2: with it on, Z2 shows the
    # possible problem and the next step before «¿Qué le facilitaría seguir este
    # plan?» (owner decision 2026-12-01, ADR 0022 amendment). Set here, not left
    # to a code default; "false" would bring back a Z2 with no explanation.
    REPORT_V3_ENABLED = "true"
    # Paediatric funnel (protocol v0.4). Results stay pending paediatric review.
    KIDS_FUNNEL_ENABLED = "true"
  }
  secret_env_vars = {
    DATABASE_URL = { secret_id = "morpheo-db-url", version = "latest" }
    # The key the AI needs (always on: AI_EXTRACTION_ENABLED above, ADR 0031).
    # The OpenAI endpoint is the code default. The same key report uses.
    OPENAI_API_KEY = { secret_id = "OPENAI_API_KEY", version = "latest" }
  }
  labels = { app = "somnus", service = "morpheo", env = var.env }

  depends_on = [
    module.project_apis_backend,
    google_secret_manager_secret_iam_member.morpheo_openai_api_key,
  ]
}

module "run_report" {
  source                = "../../modules/cloud-run-service"
  project_id            = var.project_id
  region                = var.region
  service_name          = "somnus-report-service"
  service_account_email = module.sa_report.email
  public                = false
  # ADR 0008 wants this service private, and it is not, deliberately and
  # temporarily. `INTERNAL_ONLY` would block somnus-edge-api, which reaches this
  # service over its run.app URL with no VPC routing: Cloud Run is not a source
  # Google counts as internal ingress, and the rejection happens before the
  # `run.invoker` binding edge-api holds is ever consulted (verified against
  # Google's ingress documentation, 2026-09-17; the live services had already
  # been flipped to ALL out of band, which is most likely why).
  #
  # So this declares what is running rather than proposing an outage. ADR 0008's
  # intent is UNMET and needs a real connectivity decision -- Direct VPC egress
  # on edge-api, or an internal Application Load Balancer -- which is an
  # architecture change, not a flag.
  #
  # IAM is unaffected: `public` stays false, so allUsers gets nothing and only
  # edge-api's service account can invoke this.
  ingress = "INGRESS_TRAFFIC_ALL"
  env_vars = {
    ENV              = "production"
    LOG_LEVEL        = "info"
    SERVICE_NAME     = "somnus-report-service"
    LOG_FORMAT       = "json"
    MORPHEO_BASE_URL = "https://morpheo-service-lx3fvb5r5q-ey.a.run.app"
    # Uploaded corpus originals (owner decision 2026-10-18, Addendum B §B6.3).
    CORPUS_FILES_BUCKET = module.corpus_files_bucket.bucket_name
    # Proofreading Drive documents with Gemini on Vertex AI in the EU (ADR 0019),
    # with this service's own identity (roles/aiplatform.user below): no key.
    # Drive translation is on. Proofread thinking is low.
    PROOFREAD_ENABLED  = "true"
    PROOFREAD_MODEL    = "gemini-3.5-flash"
    PROOFREAD_THINKING = "low"
    TRANSLATE_ENABLED  = "true"
    VERTEX_PROJECT     = var.project_id
    VERTEX_LOCATION    = var.region
  }
  # OPENAI_API_KEY: embeddings, and the AI wording job
  # (`python -m report.jobs.generate_rewrites`, GPT-6 Luna at xhigh effort -- the
  # code defaults, owner decision 2026-10-16). The service itself never calls
  # the chat model: it only prints rewordings a human approved in the review
  # queue. AI_REWRITE_ENABLED defaults on in `report.settings.config`; set it to
  # "false" here to print every report deterministically.
  secret_env_vars = {
    DATABASE_URL   = { secret_id = "report-db-url", version = "latest" }
    OPENAI_API_KEY = { secret_id = "OPENAI_API_KEY", version = "latest" }
    # The reference corpus's own logical database (Addendum B §B3, ADR 0010).
    # Never set before 2026-10-18, so the service fell back to its local-dev
    # default (127.0.0.1) and every corpus route answered 500 in production.
    CONTENT_DATABASE_URL = { secret_id = "content-db-url", version = "latest" }
  }
  labels = { app = "somnus", service = "report", env = var.env }

  # The IAM binding must exist before a revision that mounts the secret starts:
  # Cloud Run resolves `value_source` at deploy time, and a revision whose
  # service account cannot read the secret fails to come up.
  depends_on = [
    module.project_apis_backend,
    google_secret_manager_secret_iam_member.report_openai_api_key,
    google_secret_manager_secret_iam_member.report_content_db_url,
  ]
}

module "run_worker" {
  source                = "../../modules/cloud-run-service"
  project_id            = var.project_id
  region                = var.region
  service_name          = "somnus-worker"
  service_account_email = module.sa_worker.email
  public                = false
  # The same deliberate, temporary exception as identity (see run_identity):
  # edge-api calls the worker over its run.app URL with no VPC routing, so
  # `INTERNAL_ONLY` rejected every call with a 404 before IAM was consulted --
  # the sign-in email and the console's audit views never reached it. IAM still
  # gates it: only edge-api's account holds run.invoker (module.iam_worker).
  # ADR 0008's private-ingress intent stays UNMET pending the connectivity
  # decision noted there.
  ingress = "INGRESS_TRAFFIC_ALL"
  env_vars = {
    LOG_LEVEL            = "info"
    SERVICE_NAME         = "somnus-worker"
    LOG_FORMAT           = "json"
    NODE_ENV             = "production"
    NOTIFICATIONS_DB_SSL = "true"
    AUDIT_DB_SSL         = "true"
    # The staff Drive's private bucket (ADR 0019). No credential: the worker's
    # own identity holds objectAdmin on that bucket alone.
    DRIVE_BUCKET = module.staff_drive_bucket.bucket_name
    ENV          = "production"
    # Transactional email from the domain authenticated in Brevo (DKIM brevo1/
    # brevo2 + DMARC on thesomnus.com), so it reaches the inbox.
    # The retention jobs call Morpheo's maintenance endpoints (it owns the
    # data). Unset, the worker defaulted to 127.0.0.1 and every cleanup failed.
    MORPHEO_BASE_URL   = "https://morpheo-service-lx3fvb5r5q-ey.a.run.app"
    BREVO_SENDER_EMAIL = "access@thesomnus.com"
    BREVO_SENDER_NAME  = "The Somnus"
    # Reading Drive documents aloud with Google Cloud Text-to-Speech (ADR 0019),
    # with the worker's own identity: no key.
    TTS_ENABLED = "true"
  }
  secret_env_vars = {
    NOTIFICATIONS_DATABASE_URL = { secret_id = "notifications-db-url", version = "latest" }
    AUDIT_DATABASE_URL         = { secret_id = "audit-db-url", version = "latest" }
    BREVO_API_KEY              = { secret_id = "brevo-api-key", version = "latest" }
    ASSEMBLYAI_API_KEY         = { secret_id = "assemblyai-api-key", version = "latest" }
  }
  labels = { app = "somnus", service = "worker", env = var.env }

  # The worker reads BREVO_API_KEY at start-up: its access must exist first.
  depends_on = [
    module.project_apis_backend,
    google_secret_manager_secret_iam_member.worker_brevo_api_key,
    google_secret_manager_secret_iam_member.worker_assemblyai_api_key,
  ]
}

# --- Cloud Run IAM: only somnus-edge-api may invoke the private four ---

module "iam_identity" {
  source          = "../../modules/cloud-run-iam"
  project_id      = var.project_id
  region          = var.region
  service_name    = module.run_identity.service_name
  invoker_members = [module.sa_edge_api.member]
}

module "iam_morpheo" {
  source       = "../../modules/cloud-run-iam"
  project_id   = var.project_id
  region       = var.region
  service_name = module.run_morpheo.service_name
  # edge-api, and the report service: it reads Morpheo's approved content and
  # clinical sources to render a report and to run its jobs (generate_rewrites,
  # index_sources). Without it every report render was refused with a 403.
  # The worker too: its scheduled jobs ask Morpheo to delete expired rows.
  invoker_members = [module.sa_edge_api.member, module.sa_report.member, module.sa_worker.member]
}

module "iam_report" {
  source          = "../../modules/cloud-run-iam"
  project_id      = var.project_id
  region          = var.region
  service_name    = module.run_report.service_name
  invoker_members = [module.sa_edge_api.member]
}

module "iam_worker" {
  source       = "../../modules/cloud-run-iam"
  project_id   = var.project_id
  region       = var.region
  service_name = module.run_worker.service_name
  # edge-api (notifications, audit) and the scheduled retention jobs.
  invoker_members = [module.sa_edge_api.member, module.sa_scheduler.member]
}

# --- Storage: report PDFs (build plan §5.6, §9) ---

module "reports_bucket" {
  source         = "../../modules/cloud-storage-bucket"
  project_id     = var.project_id
  region         = var.region
  bucket_name    = "${var.project_id}-reports"
  writer_members = [module.sa_report.member]

  depends_on = [module.project_apis_backend]
}

# --- Storage: profile photos (build plan §9 "controlled attachments") ---
#
# Personal data under the right to erasure: no versioning. Soft delete keeps
# a deleted or overwritten object for 30 days. ADR 0018 said a removal is
# final; this is a recovery window, and the ADR is amended in a separate
# docs change. It applies only to objects deleted after it takes effect.
# The lifecycle rule is unchanged. Only edge-api reads and writes it; the
# SPA reaches a photo through an authenticated edge-api route, never the bucket.
module "profile_photos_bucket" {
  source                        = "../../modules/cloud-storage-bucket"
  project_id                    = var.project_id
  region                        = var.region
  bucket_name                   = "${var.project_id}-profile-photos"
  writer_members                = [module.sa_edge_api.member]
  versioning                    = false
  soft_delete_retention_seconds = local.object_recovery_seconds

  depends_on = [module.project_apis_backend]
}

# --- Storage: the staff Drive (ADR 0019, owner decisions 2026-10-17/18) ---
#
# End-to-end encrypted in the admin console: the bucket holds ciphertext,
# public keys and folder manifests, nothing the platform can read. No database
# (the owner chose against TiDB for it) and no secret. No versioning. Soft
# delete keeps a deleted or overwritten object for 30 days: ADR 0019 said a
# deletion is final; this is a recovery window, and the ADR is amended in a
# separate docs change. It applies only to objects deleted after it takes
# effect. The lifecycle rule is unchanged. Only the worker reads and writes it.
module "staff_drive_bucket" {
  source                        = "../../modules/cloud-storage-bucket"
  project_id                    = var.project_id
  region                        = var.region
  bucket_name                   = "${var.project_id}-staff-drive"
  writer_members                = [module.sa_worker.member]
  versioning                    = false
  soft_delete_retention_seconds = local.object_recovery_seconds

  depends_on = [module.project_apis_backend]
}

# --- Storage: reference-corpus originals (owner decision 2026-10-18) ---
#
# The PDF and Word files admins upload to the corpus, kept as uploaded so they
# can be viewed and downloaded again. Admin-authored and not re-derivable. No
# versioning, because every object name carries its SHA-256 and is written
# once. Soft delete is 30 days, not Google's 7-day default: ADR 0019 said a
# deletion is final; this is a recovery window, and the ADR is amended in a
# separate docs change. It applies only to objects deleted after it takes
# effect. The lifecycle rule is unchanged. Only the report service's corpus
# module reads and writes it; the console downloads through edge-api, never
# from the bucket.
module "corpus_files_bucket" {
  source                        = "../../modules/cloud-storage-bucket"
  project_id                    = var.project_id
  region                        = var.region
  bucket_name                   = "${var.project_id}-corpus-files"
  writer_members                = [module.sa_report.member]
  versioning                    = false
  soft_delete_retention_seconds = local.object_recovery_seconds

  depends_on = [module.project_apis_backend]
}

# --- Storage: database exports (owner decision 2026-11-11) ---
#
# Dump files. No service account and no IAM binding: how TiDB Cloud
# authenticates to Cloud Storage is unverified and is decided later.
# Versioning stays off. Soft delete keeps a deleted or overwritten object
# for 30 days: ADR 0019 said a deletion is final; this is a recovery window,
# and the ADR is amended in a separate docs change. It applies only to
# objects deleted after it takes effect. Live objects older than 90 days
# are deleted. Labels are unset, as on every other bucket this module
# creates. force_destroy stays the module default, false.
module "db_exports_bucket" {
  source                         = "../../modules/cloud-storage-bucket"
  project_id                     = var.project_id
  region                         = var.region
  bucket_name                    = "${var.project_id}-db-exports"
  versioning                     = false
  soft_delete_retention_seconds  = local.object_recovery_seconds
  delete_live_objects_after_days = 90

  depends_on = [module.project_apis_backend]
}

# --- The former Firebase project, the-somnuss: no longer managed ---
#
# Firebase moved into var.project_id (ADR 0017, firebase-consolidation.tf).
# These blocks drop the old project's resources from Terraform state WITHOUT
# destroying them: the old sites and Authentication stay as they are until the
# project itself is deleted by hand, which is the operator's call.
removed {
  from = module.project_apis_firebase
  lifecycle {
    destroy = false
  }
}

removed {
  from = google_firebase_project.this
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.hosting_marketing
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.hosting_app
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.budget_alert_firebase
  lifecycle {
    destroy = false
  }
}

# --- Secrets: managed outside Terraform (build plan: no secret values in code) ---
#
# Every secret this project uses -- the seven database/cookie secrets the services
# mount, BOOTSTRAP_SUPER_ADMIN_EMAIL, and OPENAI_API_KEY -- was created by hand in
# Secret Manager and is NOT managed here. Terraform references them by id where a
# service mounts one, and owns none of them.
#
# There used to be a `module "bootstrap_secret"` that declared
# BOOTSTRAP_SUPER_ADMIN_EMAIL as a resource. It had never been applied (no
# google_secret_manager_secret exists in state), the secret already existed, so
# applying it would have failed with 409 -- and importing it instead would have
# been worse: the secret-manager module pins `user_managed` replication to
# var.region, the live secret is AUTOMATIC, and replication is immutable, so
# Terraform would have planned to DESTROY AND RECREATE a live secret.
#
# Nothing at runtime reads BOOTSTRAP_SUPER_ADMIN_EMAIL: only the manually invoked
# `bootstrap:super-admin` script does, with the operator's own credentials.

# --- Read access to the embedding key (build plan §3.6b / Addendum B §B2a) ---
#
# Least privilege, and narrower than the project: `local.baseline_roles` grants
# no Secret Manager access to any runtime service account, and this does not
# change that. Each binding grants one service account read on one secret -- the
# same shape the seven database/cookie secrets already have, which were granted
# by hand.
#
# The report service embeds: the Index A batch job (Checkpoint 11.3/16.0)
# and the Index B corpus indexer (Checkpoint 16.4) both read OPENAI_API_KEY
# through `report.settings.config`. Morpheo reads the same key: extraction is
# on by the code default, and the OpenAI endpoint is the code default.
#
# The secret itself is referenced, never created -- see the secrets note above.
data "google_secret_manager_secret" "openai_api_key" {
  project   = var.project_id
  secret_id = "OPENAI_API_KEY"
}

resource "google_secret_manager_secret_iam_member" "report_openai_api_key" {
  project   = var.project_id
  secret_id = data.google_secret_manager_secret.openai_api_key.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_report.member
}

# Morpheo reads the same key: its AI is always on (AI_EXTRACTION_ENABLED = "true"
# on the service, ADR 0031). The OpenAI endpoint is the code default.
resource "google_secret_manager_secret_iam_member" "morpheo_openai_api_key" {
  project   = var.project_id
  secret_id = data.google_secret_manager_secret.openai_api_key.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_morpheo.member
}

# --- The reference corpus's database URL (Addendum B §B3) ---
#
# Created by hand like every other database secret (see the secrets note above)
# -- it holds a credential -- and referenced here only to grant the report
# service read on it. `data` fails the plan loudly if it does not exist yet,
# which is the right order: the secret first, then the service that mounts it.
data "google_secret_manager_secret" "content_db_url" {
  project   = var.project_id
  secret_id = "content-db-url"
}

resource "google_secret_manager_secret_iam_member" "report_content_db_url" {
  project   = var.project_id
  secret_id = data.google_secret_manager_secret.content_db_url.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_report.member
}

# --- Notification queue (build plan §5.7) ---
#
# The worker's Notification module is a Cloud Tasks consumer. edge-api queues
# an email and answers at once; Cloud Tasks pushes it to the worker (waking it
# if needed) and retries a 503 up to max_attempts -- the same 5 the module's
# dead-letter policy counts to. Before this queue, the sign-in request waited
# for the worker's cold start and the Brevo call (~10 s of a ~19 s answer).
module "notifications_queue" {
  source     = "../../modules/cloud-tasks-queue"
  project_id = var.project_id
  region     = var.region
  queue_id   = "notifications"

  depends_on = [module.project_apis_backend]
}

# edge-api may add tasks to this queue and nothing else.
resource "google_cloud_tasks_queue_iam_member" "edge_enqueue_notifications" {
  project  = var.project_id
  location = var.region
  name     = module.notifications_queue.name
  role     = "roles/cloudtasks.enqueuer"
  member   = module.sa_edge_api.member
}

# Cloud Tasks signs each push as edge-api's own account (which already holds
# run.invoker on the worker), and naming an account as a task's identity takes
# actAs on it. Granted on that one account to itself -- not project-wide.
resource "google_service_account_iam_member" "edge_tasks_act_as_self" {
  service_account_id = module.sa_edge_api.name
  role               = "roles/iam.serviceAccountUser"
  member             = module.sa_edge_api.member
}

# --- edge-api keep-warm ping (build plan §2, pre-approved) ---
#
# "Optional and pre-approved if login latency becomes a real complaint": it
# has (2026-10-16, ~9 s of edge-api cold start on sign-in). Every 10 minutes,
# 07:00-24:00 Europe/Madrid, a GET to the public liveness route. Nothing else
# is kept warm; min instances stay 0 everywhere.
# --- Retention: unclaimed assessments after 30 days (build plan §14) ---
#
# The privacy policy promises it; nothing ran it. Daily, Cloud Scheduler calls
# the worker (OIDC as somnus-scheduler), the worker computes the cutoff and asks
# Morpheo, which owns the data, to delete open sessions older than 30 days.

module "cleanup_unclaimed_assessments" {
  source                     = "../../modules/cloud-scheduler-job"
  project_id                 = var.project_id
  region                     = var.region
  job_id                     = "cleanup-unclaimed-assessments"
  schedule                   = "30 3 * * *"
  time_zone                  = "Europe/Madrid"
  http_uri                   = "${module.run_worker.url}/internal/v1/jobs/cleanup-unclaimed-assessments"
  oidc_service_account_email = module.sa_scheduler.email
  oidc_audience              = module.run_worker.url

  depends_on = [module.project_apis_backend, module.iam_worker]
}

# Claim tokens past their 72 h TTL (privacy policy; blocker before the first
# real patient). Hourly, so none outlives 72 h by more than an hour. Same
# worker endpoint pattern and scheduler identity as the 30-day cleanup.
module "cleanup_claim_tokens" {
  source                     = "../../modules/cloud-scheduler-job"
  project_id                 = var.project_id
  region                     = var.region
  job_id                     = "cleanup-claim-tokens"
  schedule                   = "15 * * * *"
  time_zone                  = "Europe/Madrid"
  http_uri                   = "${module.run_worker.url}/internal/v1/jobs/cleanup-claim-tokens"
  oidc_service_account_email = module.sa_scheduler.email
  oidc_audience              = module.run_worker.url

  depends_on = [module.project_apis_backend, module.iam_worker]
}

# Not live, deletes data, pending review.
# --- Retention: Morpheo case records after 24 months (ADR 0024) ---
#
# Every interview has a case record that outlives the interview itself. The
# owner decided on 2026-11-03 to keep it 24 months from the day the interview
# started; the privacy policy and the DPIA say the same. Daily, the worker
# computes the cutoff (calendar months, UTC) and asks Morpheo, which owns the
# data, to delete the cases started before it, with everything recorded about
# them. The period itself lives in the worker (FUNNEL_CASE_RETENTION_MONTHS).

module "cleanup_funnel_cases" {
  count = var.cleanup_funnel_cases_enabled ? 1 : 0

  source                     = "../../modules/cloud-scheduler-job"
  project_id                 = var.project_id
  region                     = var.region
  job_id                     = "cleanup-funnel-cases"
  schedule                   = "45 3 * * *"
  time_zone                  = "Europe/Madrid"
  http_uri                   = "${module.run_worker.url}/internal/v1/jobs/cleanup-funnel-cases"
  oidc_service_account_email = module.sa_scheduler.email
  oidc_audience              = module.run_worker.url

  depends_on = [module.project_apis_backend, module.iam_worker]
}

# Not live, deletes data, pending review.
# --- Retention: the delivery log after 90 days (ADR 0025) ---
#
# The Notification module logs every email it sends, with the recipient's address,
# to diagnose a failed delivery. That is a matter of days, so the log is purged at
# 90 days (`NOTIFICATION_LOG_RETENTION_DAYS` in the worker). Account deletion
# erases a person's records at once; this clears the rest.

module "cleanup_notification_log" {
  count = var.cleanup_notification_log_enabled ? 1 : 0

  source                     = "../../modules/cloud-scheduler-job"
  project_id                 = var.project_id
  region                     = var.region
  job_id                     = "cleanup-notification-log"
  schedule                   = "0 4 * * *"
  time_zone                  = "Europe/Madrid"
  http_uri                   = "${module.run_worker.url}/internal/v1/notifications/purge"
  oidc_service_account_email = module.sa_scheduler.email
  oidc_audience              = module.run_worker.url

  depends_on = [module.project_apis_backend, module.iam_worker]
}

module "edge_api_warm_ping" {
  source      = "../../modules/cloud-scheduler-job"
  project_id  = var.project_id
  region      = var.region
  job_id      = "edge-api-warm-ping"
  schedule    = "*/10 7-23 * * *"
  time_zone   = "Europe/Madrid"
  http_method = "GET"
  http_uri    = "${module.run_edge_api.url}/health/live"

  depends_on = [module.project_apis_backend]
}

# --- Sign-in links by email (worker + Brevo) ---
#
# edge-api asks Firebase for a sign-in link WITHOUT having Firebase send it,
# then hands it to the worker, which emails it through Brevo from our domain.
#
# Generating that link needs exactly one permission. The predefined role that
# holds it (roles/firebaseauth.admin) could also delete users and change the
# Auth configuration; this custom role holds that one permission and nothing
# else.
resource "google_project_iam_custom_role" "sign_in_link_issuer" {
  project     = var.project_id
  role_id     = "somnusSignInLinkIssuer"
  title       = "Somnus sign-in link issuer"
  description = "Generate passwordless sign-in links (sent by The Somnus, not by Firebase). Nothing else."
  permissions = ["firebaseauth.users.sendEmail"]
}

resource "google_project_iam_member" "edge_sign_in_link_issuer" {
  project = var.project_id
  role    = google_project_iam_custom_role.sign_in_link_issuer.name
  member  = module.sa_edge_api.member
}

# Gemini on Vertex AI for proofreading Drive documents (ADR 0019): the report
# service, which holds the provider abstraction (build plan §3.6), may call
# models in this project, and nothing more.
resource "google_project_iam_member" "report_vertex_user" {
  project = var.project_id
  role    = "roles/aiplatform.user"
  member  = module.sa_report.member
}

# The Brevo API key: created by hand in Secret Manager (never in Terraform
# state), read by the worker alone -- the only service that sends email.
data "google_secret_manager_secret" "brevo_api_key" {
  project   = var.project_id
  secret_id = "brevo-api-key"
}

resource "google_secret_manager_secret_iam_member" "worker_brevo_api_key" {
  project   = var.project_id
  secret_id = data.google_secret_manager_secret.brevo_api_key.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_worker.member
}

# The AssemblyAI API key, for dictation in Drive documents (owner decision
# 2026-11-02, ADR 0019): created by hand in Secret Manager like Brevo's, read by
# the worker alone, which gives browsers one-minute streaming tokens instead.
data "google_secret_manager_secret" "assemblyai_api_key" {
  project   = var.project_id
  secret_id = "assemblyai-api-key"
}

resource "google_secret_manager_secret_iam_member" "worker_assemblyai_api_key" {
  project   = var.project_id
  secret_id = data.google_secret_manager_secret.assemblyai_api_key.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = module.sa_worker.member
}

# --- Sessions store (build plan §9 / ADR 0006) ---
#
# edge-api holds server-side sessions in Firestore: the cookie carries an opaque
# id and all state lives here, so revoking a session is immediate rather than
# waiting for a token to expire (§5.3 / §10). Enabling firestore.googleapis.com
# does not create a database, and until this resource existed there was none in
# either project -- every `POST /v1/sessions` failed with gRPC 5 NOT_FOUND on the
# first write, which is how this was found on 2026-09-17.
#
# In `the-somnus`, the service's OWN project, deliberately. `the-somnuss` exists
# because Firebase Hosting and Auth need a Firebase project, not because the
# platform lives there -- TiDB, Secret Manager and all five service accounts are
# here. Same-project access also needs no cross-project grant, which the header
# comment above had flagged as the thing to add "at that checkpoint, not guessed
# now". This is that checkpoint, and the answer is that no cross-project grant is
# needed at all.
resource "google_firestore_database" "sessions" {
  project     = var.project_id
  name        = "(default)"
  location_id = var.region
  type        = "FIRESTORE_NATIVE"

  # Sessions hold no clinical record, so point-in-time recovery and backup
  # schedules stay off (owner decision 2026-11-11). Delete protection is on,
  # and prevent_destroy makes a plan that would destroy this database fail.
  # deletion_policy stays DELETE: the protection is what blocks the destroy.
  delete_protection_state = "DELETE_PROTECTION_ENABLED"
  deletion_policy         = "DELETE"

  lifecycle {
    prevent_destroy = true
  }

  depends_on = [module.project_apis_backend]
}

# --- Firestore documents expire (ADR 0025) ---
#
# A session document holds the person's email, and the store only ever rejected an
# expired one on read: nothing deleted it, so every address that had ever signed in
# stayed here. With a TTL policy Firestore deletes the document after `expiresAt`
# (typically within a day of it). Account deletion removes the person's sessions
# at once; this is what clears the ones nobody asked to erase.
# Not live, deletes data, pending review.
resource "google_firestore_field" "sessions_ttl" {
  count      = var.sessions_ttl_enabled ? 1 : 0
  project    = var.project_id
  database   = google_firestore_database.sessions.name
  collection = "sessions"
  field      = "expiresAt"

  ttl_config {}
}

# The sign-in-link throttle keeps a hash of the address and the time of the last
# link. It only matters for a minute; the policy removes it long after that.
# Not live, deletes data, pending review.
resource "google_firestore_field" "sign_in_link_throttle_ttl" {
  count      = var.sign_in_link_throttle_ttl_enabled ? 1 : 0
  project    = var.project_id
  database   = google_firestore_database.sessions.name
  collection = "sign_in_link_throttle"
  field      = "lastSentAt"

  ttl_config {}
}

# --- Cost guardrail (build plan §2) ---
# One budget per project: Firebase Hosting/Auth free-tier usage means
# the-somnuss should rarely approach its (smaller) budget, but §2 says
# every environment gets budget alerts, not just the one doing the
# expensive Cloud Run work.

module "budget_alert_backend" {
  source              = "../../modules/budget-alert"
  project_id          = var.project_id
  billing_account_id  = var.billing_account_id
  budget_amount_units = var.budget_amount_units
  display_name        = "The Somnus backend (${var.project_id}) - ${var.env} monthly budget"

  depends_on = [module.project_apis_backend]
}

# --- Baseline monitoring alert ---
# A conservative placeholder, not a tuned SLO (build plan Checkpoint
# 13.3 re-tunes thresholds from real traffic). Watches somnus-edge-api,
# the only publicly-reachable service, for a sustained 5xx rate.
#
# An alert with no notification channel fires into the console and tells
# no one; this one emails the operations inbox.

resource "google_monitoring_notification_channel" "ops_email" {
  project      = var.project_id
  display_name = "The Somnus operations (email)"
  type         = "email"
  labels = {
    email_address = var.ops_alert_email
  }

  depends_on = [module.project_apis_backend]
}

module "alert_edge_api_5xx" {
  source                 = "../../modules/monitoring-alert"
  project_id             = var.project_id
  notification_channels  = [google_monitoring_notification_channel.ops_email.id]
  display_name           = "somnus-edge-api: sustained 5xx rate"
  condition_display_name = "5xx responses > 5/min for 5 minutes"
  filter                 = <<-EOT
    resource.type="cloud_run_revision"
    resource.labels.service_name="${module.run_edge_api.service_name}"
    metric.type="run.googleapis.com/request_count"
    metric.labels.response_code_class="5xx"
  EOT
  comparison             = "COMPARISON_GT"
  threshold_value        = 5
  duration               = "300s"
  documentation          = "somnus-edge-api is returning 5xx responses at a sustained rate. This is a conservative dev-environment placeholder threshold, re-tuned from observed baselines at build plan Checkpoint 13.3."

  depends_on = [module.project_apis_backend]
}
