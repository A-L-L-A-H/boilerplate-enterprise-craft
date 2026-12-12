variable "name_prefix" {
  description = "Prefix applied to the bucket name."
  type        = string
}

variable "bucket_suffix" {
  description = "Suffix identifying the bucket purpose."
  type        = string
  default     = "artifacts"
}

variable "force_destroy" {
  description = "Whether the bucket may be destroyed while holding objects."
  type        = bool
  default     = false
}

variable "noncurrent_version_expiration_days" {
  description = "Days before noncurrent object versions expire."
  type        = number
  default     = 30
}

variable "tags" {
  description = "Tags applied to every resource."
  type        = map(string)
  default     = {}
}
