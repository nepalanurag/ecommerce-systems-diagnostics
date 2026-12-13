resource "aws_glue_catalog_database" "lakehouse" {
  name        = replace("${var.project_name}_${var.environment}", "-", "_")
  description = "Hive-partitioned Parquet lakehouse catalog for clickstream and order-service events."
}

resource "aws_glue_crawler" "curated_events" {
  name          = "${var.project_name}-${var.environment}-curated-crawler"
  database_name = aws_glue_catalog_database.lakehouse.name
  role          = aws_iam_role.etl_runner.arn

  s3_target {
    path = "s3://${aws_s3_bucket.lakehouse.bucket}/curated/"
  }

  schema_change_policy {
    delete_behavior = "LOG"
    update_behavior = "UPDATE_IN_DATABASE"
  }
}

resource "aws_athena_workgroup" "analytics" {
  name          = "${var.project_name}-${var.environment}-wg"
  force_destroy = true

  configuration {
    enforce_workgroup_configuration    = true
    publish_cloudwatch_metrics_enabled = true
    bytes_scanned_cutoff_per_query     = 1073741824 # 1 GB safety guardrail

    result_configuration {
      output_location = "s3://${aws_s3_bucket.lakehouse.bucket}/athena-results/"
      encryption_configuration {
        encryption_option = "SSE_S3"
      }
    }
  }
}
