output "endpoint" {
  description = "Hostname of the database endpoint."
  value       = aws_db_instance.this.address
}

output "port" {
  description = "Port the database listens on."
  value       = aws_db_instance.this.port
}

output "name" {
  description = "Name of the application database."
  value       = aws_db_instance.this.db_name
}

output "username" {
  description = "Master username of the database."
  value       = aws_db_instance.this.username
}

output "password_secret_arn" {
  description = "ARN of the secret holding the database password."
  value       = aws_secretsmanager_secret.master_password.arn
}

output "database_url_secret_arn" {
  description = "ARN of the secret holding the full connection URL."
  value       = aws_secretsmanager_secret.database_url.arn
}
