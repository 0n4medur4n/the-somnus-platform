# One Docker repository holds every service's images, distinguished by
# image path (e.g. somnus-edge-api, somnus-identity-service, ...). A
# per-service registry is unnecessary operational overhead at this scale.

resource "google_artifact_registry_repository" "docker" {
  project       = var.project_id
  location      = var.region
  repository_id = var.repository_id
  description   = var.description
  format        = "DOCKER"

  # Dry run until a later change sets this false. The first apply only
  # logs what would be deleted; nothing is removed yet.
  cleanup_policy_dry_run = true

  # Keep the 10 most recent versions of each image, however old. Tagged
  # versions are deleted only after 30 days and only when they are also
  # outside those 10. Untagged versions still go after 7 days. KEEP wins
  # over DELETE, so a rollback image inside the 10 is kept past 30 days.
  cleanup_policies {
    id     = "keep-recent-tagged"
    action = "KEEP"
    most_recent_versions {
      keep_count = 10
    }
  }

  cleanup_policies {
    id     = "delete-old-untagged"
    action = "DELETE"
    condition {
      tag_state  = "UNTAGGED"
      older_than = "604800s" # 7 days
    }
  }

  cleanup_policies {
    id     = "delete-old-tagged"
    action = "DELETE"
    condition {
      tag_state  = "TAGGED"
      older_than = "2592000s" # 30 days
    }
  }
}
