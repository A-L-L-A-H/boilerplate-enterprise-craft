variable "name_prefix" {
  description = "Prefix applied to every resource name."
  type        = string
}

variable "vpc_id" {
  description = "VPC the database is deployed into."
  type        = string
}

variable "subnet_ids" {
  description = "Subnets the database subnet group spans."
  type        = list(string)
}

variable "security_group_ids" {
  description = "Security groups allowed to reach the database."
  type        = list(string)
  default     = []
}

variable "database_name" {
  description = "Name of the application database."
  type        = string
  default     = "craft"
}

variable "username" {
  description = "Master username for the database."
  type        = string
  default     = "craft"
}

variable "instance_class" {
  description = "Instance class of the database."
  type        = string
  default     = "db.t4g.medium"
}

variable "allocated_storage" {
  description = "Allocated storage in GiB."
  type        = number
  default     = 50
}

variable "multi_az" {
  description = "Whether to run the database across multiple availability zones."
  type        = bool
  default     = false
}

variable "enable_public_access" {
  description = "Whether the database is reachable from outside the VPC."
  type        = bool
  default     = false
}

variable "backup_retention_period" {
  description = "Number of days to retain automated backups."
  type        = number
  default     = 7
}

variable "tags" {
  description = "Tags applied to every resource."
  type        = map(string)
  default     = {}
}
