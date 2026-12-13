variable "aws_region" {
  description = "AWS region for the S3 medallion lakehouse, DynamoDB, and Athena."
  type        = string
  default     = "us-east-1"
}

variable "project_name" {
  description = "Resource naming prefix for the unified DE+DS lakehouse."
  type        = string
  default     = "esd-lakehouse"
}

variable "environment" {
  description = "Deployment environment tag (dev, staging, prod)."
  type        = string
  default     = "dev"
}

variable "dlq_retention_days" {
  description = "Days before quarantined dead-letter JSON logs expire from S3."
  type        = number
  default     = 30
}
