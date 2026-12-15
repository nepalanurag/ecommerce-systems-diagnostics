# Pipeline Observability & Incident Troubleshooting Runbook

## 1. Automated Operational Gates

| Check | Module | Threshold / SLA | Failure Mode Isolated |
| :--- | :--- | :--- | :--- |
| **DLQ Spike Gate** | `ingestion/json_ingestor.py` | `dlq_rate <= 3.0%` | Upstream producer schema drift, malformed JSON, or negative price bugs |
| **Clickstream Data Contracts** | `spark_jobs/data_contracts.py` | `dup_rate <= 3%`, `null_cat <= 25%`, `invalid_price <= 0.5%` | Replay loops, broken taxonomy enrichment, corrupt price feeds |
| **Partition Freshness SLA** | `ingestion/observability.py` | Latest partition lag <= 24h vs reference window | Stalled ingestion cron, S3 landing delay, upstream job failure |
| **Row-Count Anomaly Gate** | `ingestion/observability.py` | Daily order/session volume within `[-3.0, +3.0]` robust MAD z-score | Silent partial truncation or duplicate batch load |
| **Warehouse Schema Tests** | `dbt_warehouse/` (`dbt test`) | 100% pass on PK uniqueness, FK relationships, accepted enums | Broken joins, duplicate surrogate keys, invalid `payment_status` |

---

## 2. Triage Playbook by Failure Type

### Scenario A: Dead-Letter Queue (`quarantine/`) Spike (`dlq_rate > 3%`)
1. Inspect `artifacts/latest_ingestion_dlq.json` (`error_breakdown`) to identify dominant `error_code` (`INVALID_JSON_SYNTAX`, `NEGATIVE_AMOUNT`, `MISSING_SESSION_KEY`).
2. Sample failed payloads directly from `data/lake/quarantine/dt=YYYY-MM-DD/dlq_orders.jsonl`.
3. Coordinate with the upstream order-service owner to patch the producer bug, re-stage fixed JSONL files into `data/landing_json/`, and replay the affected date partition:
   ```bash
   .venv/bin/python -m ingestion.json_ingestor
   .venv/bin/python -m spark_jobs.flatten_lakehouse_etl
   ```

### Scenario B: Missing or Partial Daily Partition (Row-Count / Freshness Alert)
1. Check `artifacts/latest_observability.json` (or run strict gate checks directly via `.venv/bin/python -m ingestion.observability --strict`, which exits non-zero on partition gaps, MAD volume anomalies, or DLQ spikes) for `missing_dates` or `row_count_anomalies`.
2. Re-run PySpark ingestion for the missing partition (`spark.sql.sources.partitionOverwriteMode=dynamic` ensures idempotent partition replacement without duplicating other dates):
   ```bash
   .venv/bin/python -m spark_jobs.ingest_partition
   .venv/bin/python -m spark_jobs.sessionize_funnel
   ```
3. Rebuild downstream 3NF + Star Schema tables and run integrity tests:
   ```bash
   dbt build --project-dir dbt_warehouse --profiles-dir dbt_warehouse
   ```

### Scenario C: Downstream KPI Drop (`INC-001` Style Alert)
1. Check `is_data_bug` on the incident card (`artifacts/latest_pipeline_run.json` or `http://localhost:3000`).
2. If `is_data_bug == true`: suppress merchandising alerts and follow Scenario A/B.
3. If `is_data_bug == false`: inspect the additive revenue waterfall (`volume`, `view_to_cart`, `cart_to_purchase`, `aov`) and `fact_orders.payment_latency_ms` / `payment_status` in the curated warehouse to isolate gateway failures by `(category_l1, price_tier)`.
