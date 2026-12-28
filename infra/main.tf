terraform {
  required_version = ">= 1.8, < 2.0"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.0"
    }
  }
}

resource "cloudflare_d1_database" "scores" {
  account_id       = var.account_id
  name             = "shwimp-scores"
  read_replication = { mode = "disabled" }
  lifecycle { prevent_destroy = true }
}

# Signs start tickets and keys the connection hashes. It is kept in the state file.
resource "random_password" "signing" {
  length  = 64
  special = false
  lifecycle { prevent_destroy = true }
}

resource "cloudflare_workers_script" "scores" {
  account_id         = var.account_id
  script_name        = "shwimp-scores"
  main_module        = "worker.js"
  content_file       = "${path.module}/../dist/worker.js"
  content_sha256     = filesha256("${path.module}/../dist/worker.js")
  compatibility_date = "2026-12-01"

  # Cloudflare's request logs would hold network addresses, which the design rules out.
  observability = { enabled = false }

  bindings = [
    {
      name = "DB"
      type = "d1"
      id   = cloudflare_d1_database.scores.id
    },
    {
      name = "SIGNING_SECRET"
      type = "secret_text"
      text = random_password.signing.result
    },
    # Requests a minute, counted at each Cloudflare location: writes for each player, writes for each
    # connection (network, browser and system), everything that uses the database for each network,
    # and new runs for each network. The service is made for these numbers, and a test compares them.
    {
      name         = "PLAYER_LIMIT"
      type         = "ratelimit"
      namespace_id = "1001"
      simple       = { limit = 12, period = 60 }
    },
    {
      name         = "CONN_LIMIT"
      type         = "ratelimit"
      namespace_id = "1002"
      simple       = { limit = 120, period = 60 }
    },
    {
      name         = "NET_LIMIT"
      type         = "ratelimit"
      namespace_id = "1003"
      simple       = { limit = 300, period = 60 }
    },
    {
      name         = "RUN_LIMIT"
      type         = "ratelimit"
      namespace_id = "1004"
      simple       = { limit = 600, period = 60 }
    },
  ]
}

resource "cloudflare_workers_script_subdomain" "scores" {
  account_id       = var.account_id
  script_name      = cloudflare_workers_script.scores.script_name
  enabled          = false
  previews_enabled = false
}

resource "cloudflare_workers_custom_domain" "scores" {
  account_id = var.account_id
  zone_id    = var.zone_id
  hostname   = "scores.shwimp.dev"
  service    = cloudflare_workers_script.scores.script_name
}

# The daily cleanup, at 04:17 UTC.
resource "cloudflare_workers_cron_trigger" "scores" {
  account_id  = var.account_id
  script_name = cloudflare_workers_script.scores.script_name
  schedules   = [{ cron = "17 4 * * *" }]
}
