resource "aws_dynamodb_table" "session_state" {
  name         = "${var.project_name}-${var.environment}-session-state"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "user_session"
  range_key    = "event_date"

  attribute {
    name = "user_session"
    type = "S"
  }

  attribute {
    name = "event_date"
    type = "S"
  }

  attribute {
    name = "user_id"
    type = "N"
  }

  attribute {
    name = "last_event_ts"
    type = "S"
  }

  global_secondary_index {
    name            = "user_id-last_event_ts-index"
    hash_key        = "user_id"
    range_key       = "last_event_ts"
    projection_type = "ALL"
  }

  ttl {
    attribute_name = "expires_at"
    enabled        = true
  }

  point_in_time_recovery {
    enabled = true
  }
}
