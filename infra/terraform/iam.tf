data "aws_iam_policy_document" "etl_assume_role" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["glue.amazonaws.com", "ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "etl_runner" {
  name               = "${var.project_name}-${var.environment}-etl-role"
  assume_role_policy = data.aws_iam_policy_document.etl_assume_role.json
}

data "aws_iam_policy_document" "lakehouse_access" {
  statement {
    sid = "S3MedallionLakehouseRW"
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:ListBucket",
    ]
    resources = [
      aws_s3_bucket.lakehouse.arn,
      "${aws_s3_bucket.lakehouse.arn}/*",
    ]
  }

  statement {
    sid = "DynamoDBSessionStateRW"
    actions = [
      "dynamodb:BatchWriteItem",
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:Query",
      "dynamodb:UpdateItem",
    ]
    resources = [
      aws_dynamodb_table.session_state.arn,
      "${aws_dynamodb_table.session_state.arn}/index/*",
    ]
  }

  statement {
    sid = "GlueCatalogAndAthena"
    actions = [
      "glue:GetDatabase",
      "glue:GetTable",
      "glue:GetPartitions",
      "glue:CreateTable",
      "glue:UpdateTable",
      "glue:BatchCreatePartition",
      "athena:StartQueryExecution",
      "athena:GetQueryExecution",
      "athena:GetQueryResults",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "lakehouse_access" {
  name   = "${var.project_name}-${var.environment}-lakehouse-policy"
  role   = aws_iam_role.etl_runner.id
  policy = data.aws_iam_policy_document.lakehouse_access.json
}
