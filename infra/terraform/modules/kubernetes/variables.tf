variable "name_prefix" {
  description = "Prefix applied to every resource name."
  type        = string
}

variable "region" {
  description = "AWS region the cluster runs in."
  type        = string
}

variable "subnet_ids" {
  description = "Subnets the cluster and its node groups span."
  type        = list(string)
}

variable "kubernetes_version" {
  description = "Kubernetes version of the control plane."
  type        = string
  default     = "1.34"
}

variable "enable_public_access" {
  description = "Whether the Kubernetes API server is reachable from outside the VPC."
  type        = bool
  default     = false
}

variable "instance_types" {
  description = "EC2 instance types used by the worker node group."
  type        = list(string)
  default     = ["m6i.large"]
}

variable "desired_size" {
  description = "Desired number of worker nodes."
  type        = number
  default     = 2
}

variable "min_size" {
  description = "Minimum number of worker nodes."
  type        = number
  default     = 2
}

variable "max_size" {
  description = "Maximum number of worker nodes."
  type        = number
  default     = 6
}

variable "tags" {
  description = "Tags applied to every resource."
  type        = map(string)
  default     = {}
}
