# Both come from .env, passed on by scripts/ops.mjs.

variable "account_id" {
  type = string
  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.account_id))
    error_message = "The account ID is 32 hex characters."
  }
}

variable "zone_id" {
  description = "The shwimp.dev zone."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.zone_id))
    error_message = "The zone ID is 32 hex characters."
  }
}
