output "vpc_id" {
  description = "Identifier of the environment VPC."
  value       = module.network.vpc_id
}

output "private_subnet_ids" {
  description = "Subnets used by the data plane."
  value       = module.network.private_subnet_ids
}

output "database_endpoint" {
  description = "Connection endpoint of the managed PostgreSQL database."
  value       = module.database.endpoint
}

output "database_name" {
  description = "Name of the application database."
  value       = module.database.name
}

output "database_username" {
  description = "Username used to connect to the application database."
  value       = module.database.username
}

output "database_password_secret_arn" {
  description = "ARN of the Secrets Manager entry holding the database password."
  value       = module.database.password_secret_arn
}

output "storage_bucket_id" {
  description = "Identifier of the primary object storage bucket."
  value       = module.storage.bucket_id
}

output "kubernetes_cluster_name" {
  description = "Name of the Kubernetes cluster."
  value       = module.eks.cluster_name
}

output "kubernetes_endpoint" {
  description = "API server endpoint of the Kubernetes cluster."
  value       = module.eks.endpoint
}
