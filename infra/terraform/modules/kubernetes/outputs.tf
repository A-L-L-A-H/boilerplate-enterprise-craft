output "cluster_name" {
  description = "Name of the Kubernetes cluster."
  value       = aws_eks_cluster.this.name
}

output "endpoint" {
  description = "API server endpoint of the cluster."
  value       = aws_eks_cluster.this.endpoint
}

output "certificate_authority_data" {
  description = "Base64-encoded cluster certificate authority."
  value       = aws_eks_cluster.this.certificate_authority[0].data
}

output "node_group_name" {
  description = "Name of the worker node group."
  value       = aws_eks_node_group.this.node_group_name
}
