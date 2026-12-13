output "lakehouse_bucket_name" {
  description = "S3 medallion data lake bucket (raw/, staged/, curated/, quarantine/)."
  value       = aws_s3_bucket.lakehouse.bucket
}

output "dynamodb_session_table_name" {
  description = "DynamoDB table storing NoSQL session state and user activity profiles."
  value       = aws_dynamodb_table.session_state.name
}

output "glue_database_name" {
  description = "AWS Glue Data Catalog database name."
  value       = aws_glue_catalog_database.lakehouse.name
}

output "athena_workgroup_name" {
  description = "Athena workgroup configured with 1 GB scan guardrail."
  value       = aws_athena_workgroup.analytics.name
}

output "etl_role_arn" {
  description = "Least-privilege IAM role ARN for PySpark/Glue/ingestion runners."
  value       = aws_iam_role.etl_runner.arn
}
