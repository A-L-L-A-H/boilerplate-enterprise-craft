output "bucket_id" {
  description = "Identifier of the primary bucket."
  value       = aws_s3_bucket.this.id
}

output "bucket_arn" {
  description = "ARN of the primary bucket."
  value       = aws_s3_bucket.this.arn
}
