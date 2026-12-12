variable "environment" {
  description = "Deployment environment name (local, dev, staging, production)."
  type        = string

  validation {
    condition     = contains(["local", "dev", "staging", "production"], var.environment)
    error_message = "environment must be one of: local, dev, staging, production."
  }
}

variable "region" {
  description = "AWS region for the environment."
  type        = string
  default     = "ap-southeast-1"
}

variable "name_prefix" {
  description = "Prefix applied to every resource name."
  type        = string
  default     = "craft"
}

variable "vpc_cidr" {
  description = "CIDR block for the environment VPC."
  type        = string
  default     = "10.42.0.0/16"
}

variable "availability_zones" {
  description = "Availability zones used for subnets and the database."
  type        = list(string)
  default     = ["ap-southeast-1a", "ap-southeast-1b", "ap-southeast-1c"]
}

variable "db_instance_class" {
  description = "Instance class for the managed PostgreSQL database."
  type        = string
  default     = "db.t4g.medium"
}

variable "db_allocated_storage" {
  description = "Allocated storage in GiB for the managed PostgreSQL database."
  type        = number
  default     = 50
}

variable "db_multi_az" {
  description = "Whether to deploy the database across multiple availability zones."
  type        = bool
  default     = false
}

variable "enable_public_access" {
  description = "Whether the database is reachable from outside the VPC."
  type        = bool
  default     = false
}

variable "tags" {
  description = "Additional tags applied to every resource."
  type        = map(string)
  default     = {}
}
