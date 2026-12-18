variable "project_id" {
  type = string
}

variable "region" {
  type = string
}

variable "service_name" {
  description = "Cloud Run service name, e.g. somnus-edge-api."
  type        = string
}

variable "service_account_email" {
  description = "Runtime service account email (least privilege, one per service)."
  type        = string
}

variable "image" {
  description = <<-EOT
    Container image to deploy. Defaults to Google's public placeholder
    image so Terraform can create the service shell before CI/CD has
    ever pushed a real image (build plan Phase 13.3). Once a real
    deploy pipeline updates the image, Terraform ignores drift on this
    field (see lifecycle block) so plan/apply stop fighting CI/CD over it.
  EOT
  type        = string
  default     = "us-docker.pkg.dev/cloudrun/container/hello:latest"
}

variable "ingress" {
  description = <<-EOT
    Explicit Cloud Run ingress, overriding the value derived from `public`.
    Null (the default) keeps the derived behaviour: ALL when public,
    INTERNAL_ONLY otherwise.

    This exists because INTERNAL_ONLY does not do what ADR 0008 assumed it
    did. Google's ingress documentation enumerates what counts as internal --
    internal Application Load Balancer, VPC Service Controls perimeters, VPC
    networks in the same project, shared VPC, and a closed list of products
    (Cloud Scheduler, Cloud Tasks, Dialogflow CX, Eventarc, Gemini
    Enterprise, Pub/Sub, synthetic monitors, Workflows, BigQuery). **Cloud Run
    is not on that list.** A Cloud Run service calling another over its
    run.app URL, with no VPC connector and no Direct VPC egress, is therefore
    external traffic and is rejected at the network layer -- before IAM is
    consulted, so a `run.invoker` binding does not rescue it.

    Setting this to INGRESS_TRAFFIC_ALL is NOT the same as setting
    `public = true`: `public` additionally grants allUsers `run.invoker`,
    which would make the service publicly invokable. Ingress alone leaves IAM
    closed, so the service stays reachable only by a caller holding an
    explicit binding.
  EOT
  type        = string
  default     = null
}

variable "public" {
  description = "If true, ingress allows all traffic and allUsers gets run.invoker (only somnus-edge-api should set this). If false, ingress is internal-only and callers need an explicit IAM binding (see the cloud-run-iam module)."
  type        = bool
  default     = false
}

variable "min_instance_count" {
  description = "Minimum instances. Build plan §2: zero everywhere, no exceptions without a new decision."
  type        = number
  default     = 0

  validation {
    condition     = var.min_instance_count == 0
    error_message = "Build plan §2: min instances must be 0 for every Cloud Run service. Do not override without a documented, pre-approved exception."
  }
}

variable "max_instance_count" {
  type    = number
  default = 3
}

variable "cpu" {
  type    = string
  default = "1"
}

variable "memory" {
  type    = string
  default = "512Mi"
}

variable "cpu_idle" {
  description = <<-EOT
    True: CPU and memory are billed only while a request is in flight or the
    instance is starting (request-based billing). False: every second an
    instance stays alive is billed, idle time included, which defeats the
    min-instances = 0 cost policy (build plan §2) -- e.g. the edge-api warm
    ping keeps one instance billed ~17.5 h/day and hourly cleanup jobs keep
    morpheo billed ~6.5 h/day. Must always be true unless a new decision
    explicitly authorizes instance-based billing.
  EOT
  type        = bool
  nullable    = false
  default     = true

  validation {
    condition     = var.cpu_idle == true
    error_message = "Build plan §2: cpu_idle must be true (request-based CPU billing) for every Cloud Run service so idle instances are not billed."
  }
}

variable "port" {
  description = "Container port. Build plan behavioral rule: services read PORT from the environment, default 8080."
  type        = number
  default     = 8080
}

variable "env_vars" {
  description = "Plain (non-secret) environment variables."
  type        = map(string)
  default     = {}
}

variable "secret_env_vars" {
  description = <<-EOT
    Environment variables sourced from Secret Manager, as
    { ENV_VAR_NAME = { secret_id = "...", version = "latest" } }.
    Never put a secret value directly in env_vars.
  EOT
  type = map(object({
    secret_id = string
    version   = optional(string, "latest")
  }))
  default = {}
}

variable "startup_probe_path" {
  description = "HTTP path for the startup probe (e.g. /health/live). Null disables the custom probe and falls back to Cloud Run's default TCP probe -- required until a real image implementing the path is deployed (the bootstrap placeholder image does not)."
  type        = string
  default     = null
}

# Timing of the HTTP startup probe; used only when startup_probe_path is set.
# The defaults are the probe every service had before these variables existed
# (about 9 s: 3 failures, 3 s apart, 2 s timeout, no initial delay), so a caller
# that does not set them plans with no change. Cloud Run caps a startup probe
# at 240 s (period * failure_threshold).
variable "startup_probe_period_seconds" {
  description = "Seconds between startup probe attempts (1 to 240)."
  type        = number
  nullable    = false
  default     = 3

  validation {
    condition     = var.startup_probe_period_seconds >= 1 && var.startup_probe_period_seconds <= 240 && floor(var.startup_probe_period_seconds) == var.startup_probe_period_seconds
    error_message = "startup_probe_period_seconds must be a whole number from 1 to 240."
  }
}

variable "startup_probe_failure_threshold" {
  description = "Consecutive failed startup probe attempts before the instance is stopped (at least 1)."
  type        = number
  nullable    = false
  default     = 3

  validation {
    condition     = var.startup_probe_failure_threshold >= 1 && floor(var.startup_probe_failure_threshold) == var.startup_probe_failure_threshold
    error_message = "startup_probe_failure_threshold must be a whole number of at least 1."
  }

  validation {
    condition     = var.startup_probe_period_seconds * var.startup_probe_failure_threshold <= 240
    error_message = "startup_probe_period_seconds * startup_probe_failure_threshold must not exceed 240 (Cloud Run's startup probe limit)."
  }
}

variable "startup_probe_timeout_seconds" {
  description = "Seconds one startup probe attempt may take (1 to 240, and not more than the period)."
  type        = number
  nullable    = false
  default     = 2

  validation {
    condition     = var.startup_probe_timeout_seconds >= 1 && var.startup_probe_timeout_seconds <= 240 && floor(var.startup_probe_timeout_seconds) == var.startup_probe_timeout_seconds
    error_message = "startup_probe_timeout_seconds must be a whole number from 1 to 240."
  }

  validation {
    condition     = var.startup_probe_timeout_seconds <= var.startup_probe_period_seconds
    error_message = "startup_probe_timeout_seconds must not exceed startup_probe_period_seconds."
  }
}

variable "labels" {
  type    = map(string)
  default = {}
}
