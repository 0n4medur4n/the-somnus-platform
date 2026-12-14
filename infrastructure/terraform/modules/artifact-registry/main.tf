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

  # One build is three versions: the tagged index plus two untagged
  # manifests. 30 versions is about 10 builds. KEEP wins over DELETE, so
  # those versions stay however old they are. Tagged and untagged versions
  # outside that set are deleted only after 30 days. Both windows match so
  # an untagged child is not removed while its tagged index is still kept.
  cleanup_policies {
    id     = "keep-recent-tagged"
    action = "KEEP"
    most_recent_versions {
      keep_count = 30
    }
  }

  cleanup_policies {
    id     = "delete-old-untagged"
    action = "DELETE"
    condition {
      tag_state  = "UNTAGGED"
      older_than = "2592000s" # 30 days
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
