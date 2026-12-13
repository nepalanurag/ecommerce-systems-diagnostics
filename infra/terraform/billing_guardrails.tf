variable "billing_alert_email" {
  description = "Email address for AWS zero-spend ($1.00) billing alerts."
  type        = string
  default     = "nepalanurag72@gmail.com"
}

resource "aws_budgets_budget" "zero_spend" {
  name         = "${var.project_name}-${var.environment}-zero-spend"
  budget_type  = "COST"
  limit_amount = "1.0"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 50
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.billing_alert_email]
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.billing_alert_email]
  }
}
