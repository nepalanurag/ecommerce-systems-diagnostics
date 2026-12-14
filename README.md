# Unified AWS Event Lakehouse & Systems-Change Diagnostics Platform

Unified **Data Engineering + Data Science** flagship repository combining **Terraform AWS infrastructure (S3 medallion lake, DynamoDB, Glue, Athena, zero-spend budget guardrail), multi-source nested JSON + dead-letter quarantine ingestion, clustered PySpark ETL, dbt 3NF vs. SCD Type 2 Star Schema modeling, `EXPLAIN (ANALYZE, BUFFERS)` query tuning, walk-forward conformal modeling, and BH-FDR change-point root-cause triage**.

## Live Studio Workbench

- **Cloudflare Pages (Edge-Protected Static Snapshot):** https://ecommerce-systems-diagnostics.pages.dev
- **Vercel Production:** https://ecommerce-systems-diagnostics.vercel.app

Deployed as a zero-backend read-only snapshot (`app/export_static_snapshot.py` + strict CSP/HSTS/X-Frame-Options headers) so public traffic incurs `$0.00/mo` hosting cost with zero exposed compute or databases.

## Architecture

```mermaid
flowchart LR
    A1["GH Archive Public JSON<br/>(2.43M real nested events)"] --> B["Clustered PySpark ETL<br/>& Schema/DLQ Contracts"]
    A2["REES46-Schema Clickstream<br/>(2.43M events + fault suite)"] --> B
    A3["Order Service JSONL<br/>(v1/v2 + quarantine DLQ)"] --> B
    B --> C["Medallion Parquet & NoSQL<br/>(AWS S3 + DynamoDB + Athena)"]
    C --> D["PostgreSQL 16 (3NF) &<br/>dbt Star Schema (SCD2 Snapshot)"]
    D --> E["Walk-Forward Baselines<br/>GLM vs LightGBM + Split-Conformal"]
    E --> F["CUSUM + PELT + BH-FDR<br/>& Shapley Revenue Waterfall"]
    F --> G["FastAPI + Next.js 16 Workbench<br/>& Business Partner Memo"]
```

## Key Verified Results

- **Live AWS Terraform Deployment & Medallion Execution (`infra/terraform/`, `infra/aws_verify.py` in `us-east-2`):**
  - Provisioned S3 medallion bucket, DynamoDB `PAY_PER_REQUEST` session-state table, Glue Catalog database, Athena Workgroup (1 GB scan guardrail), least-privilege IAM role, and `$1.00/mo` AWS Budget guardrail (`infra/terraform/billing_guardrails.tf`) via Terraform (`hashicorp/aws v5.100.0`).
  - Uploaded medallion `raw/`, `quarantine/`, and Hive-partitioned `curated/` Parquet (`5` objects), wrote & PK-verified `100` DynamoDB session documents, and executed a live partitioned **Athena SQL query** over **1,384,821 `PushEvent` rows** (`962,757` human / `422,064` bot) in **900 ms** scanning **644,666 bytes (~0.64 MB)**, followed by clean `terraform destroy` (`$0` idle compute/storage).
- **Real Public Nested JSON at Cluster Scale (`spark_jobs/gharchive_etl.py` on `spark://spark-master:7077`):**
  - Ingested **2,427,472 real public GH Archive nested JSON events** (10 hourly `.json.gz` files from `2024-11-15`; `373,840` distinct actors, `505,317` distinct repos, `31.65%` bot skew) across a **3-node Docker Spark cluster** (1 Master + 2 Workers), quarantining corrupt lines via Spark `from_json` DLQ in **71.54s**.
  - **Gzipped JSON Full Scan vs. Hive-Partitioned Parquet Pruning (`PushEvent`):** `10.434s -> 0.342s` (**-96.72% runtime**, `1,384,821` matched rows).
  - **Bot-Skewed Aggregation (AQE off) vs. 8-Way Key Salting + AQE:** `1.581s -> 1.032s` (**-34.73% runtime**, `568,370` matched groups).
- **REES46-Schema Clickstream Sessionization & Spark Benchmarks (`spark_jobs/`):**
  - Processed **2,427,473 REES46-schema clickstream events** into **1,288,475 user sessions** (`event_date`, `event_type` partitioned Parquet); partition pruning cut 3-day `purchase` scan time **2.943s -> 0.379s (-87.12%)** and broadcast+salted join cut runtime **1.155s -> 0.514s (-55.50%)**.
- **Multi-Source JSON DLQ, NoSQL & Real `dbt snapshot` SCD Type 2:**
  - Validated **46,420 nested JSON order-service logs** (`v1 -> v2` schema evolution), routing **693 corrupt records (`1.49%`)** to `quarantine/` and upserting **44,799 session documents** into the DynamoDB-compatible NoSQL store.
  - Built **9 dbt models + 1 two-wave `dbt snapshot` (`items_snapshot`)** across 3NF (`norm_3nf.*`) and SCD2 Star Schema (`star.*`), passing **46/46 dbt checks**.
- **PostgreSQL 16 `EXPLAIN (ANALYZE, BUFFERS)` & DuckDB Query Tuning (`benchmarks/`):**
  - **PostgreSQL 16 (`benchmarks/postgres_tuning.py`, 358,512 3NF orders):** Composite B-Tree `(category_l1, payment_status, order_dt)` cut runtime `8.08 ms -> 1.01 ms` (**-87.50%**, shared buffers `6,497 -> 578`); BRIN index on `event_ts_parsed` cut `6.96 ms -> 2.15 ms` (**-69.11%**, buffers `6,399 -> 645`); Materialized View cut 3NF join aggregation `82.66 ms -> 0.10 ms` (**-99.88%**, buffers `6,659 -> 8`).
  - **DuckDB Lakehouse (`benchmarks/query_tuning.md`):** Cut query-time JSON parsing `-40.83%`, partition-pruned scan `-17.26%`, window rewrite `-22.53%`, 3NF->Star join `-65.37%`, and raw `COUNT(DISTINCT)`->`fact_sessions` `-99.46%`.
- **Walk-Forward Baselines & Hard Fault-Stress Benchmark (`modeling/`, `diagnostics/`):**
  - 3-fold walk-forward evaluation on `session_conversion_rate`: Regularized GLM (`Ridge`) achieved **0.0663 RMSE** and **90.5% empirical 90% split-conformal coverage** vs. **LightGBM 4.7.0** (**0.0687 RMSE**, **90.3% coverage**).
  - Across **15 severe + subtle (-22%) synthetic faults** plus **+85% flash-sale stress controls**, `Split-Conformal + Post-Stopping CUSUM + BH-FDR` achieved **83.3% Precision / 100.0% Recall / 0.909 F1 / 0.14 FAR/slice-week** (vs. **3.7% Precision / 1.17 FAR/slice-week** for Naive 2-Sigma and **11.5% Precision / 0.98 FAR/slice-week** for Uncalibrated CUSUM) with **100.0% root-cause classification accuracy**.
  - Screened **133 category-brand-tier daily slices** (`13` flagged), isolating `INC-001` (`electronics` checkout drop, **\$574,661.79** risk) from `INC-002` (`apparel` duplicate-view telemetry replay, **\$17,456.78** exposure).

## Repository Layout

```text
ecommerce-systems-diagnostics/
├── docker-compose.yml              # 1 Spark master + 2 Spark workers + Postgres 16 + FastAPI
├── infra/terraform/                # AWS S3 medallion, DynamoDB, Glue, Athena, IAM & $1 budget IaC
├── ingestion/
│   ├── lakehouse_storage.py        # Medallion S3/local writer + DynamoDB NoSQL store
│   ├── order_log_generator.py      # Nested JSONL generator (v1/v2 evolution + corrupt DLQ)
│   ├── json_ingestor.py            # JSON Schema gate -> raw/ + quarantine/ DLQ + NoSQL sync
│   ├── observability.py            # Freshness SLA, MAD row-count gate, DLQ spike monitor
│   └── run_dbt_snapshots.py        # Two-wave SCD Type 2 snapshot driver
├── spark_jobs/
│   ├── config.py                   # Schema definitions, paths, contract thresholds
│   ├── spark_session.py            # Cluster/local SparkSession factory (UTC, AQE, Python pinning)
│   ├── data_generator.py           # Deterministic REES46-schema clickstream generator
│   ├── data_contracts.py           # Schema, null-spike, duplicate-event, price gates
│   ├── ingest_partition.py         # Raw CSV -> Hive-partitioned Parquet
│   ├── flatten_lakehouse_etl.py    # Nested JSON mergeSchema flatten + retry deduplication ETL
│   ├── sessionize_funnel.py        # Spark SQL session funnel & hourly/daily KPI rollups
│   ├── gharchive_etl.py            # Real GH Archive nested JSON cluster ETL + skew benchmarks
│   └── benchmark_optimizations.py  # Partition pruning & Broadcast+Salting benchmarks
├── dbt_warehouse/
│   └── models/
│       ├── normalized_3nf/         # 3NF entities + FK integrity tests
│       └── star_schema/            # dim_date, dim_items_scd2 (SCD2), dim_users, fact_sessions, fact_orders
├── benchmarks/
│   ├── postgres_tuning.py          # Live PostgreSQL 16 EXPLAIN (ANALYZE, BUFFERS) suite
│   ├── query_tuning.py             # DuckDB EXPLAIN ANALYZE benchmark runner
│   └── query_tuning.md             # Before/after query optimization report
├── modeling/                       # Walk-forward GLM vs LightGBM + split-conformal intervals
├── diagnostics/                    # CUSUM + PELT + BH-FDR + waterfall + fault injector
├── app/
│   ├── api.py                      # Hardened FastAPI server (rate limiting, Turnstile, CSP)
│   ├── export_static_snapshot.py   # Static snapshot exporter for zero-cost edge hosting
│   └── frontend/                   # Next.js 16.5.1 + React 19.3.1 studio triage workbench
├── docs/
│   ├── architecture.md             # Storage & datatype tradeoff doc (JSON/NoSQL vs 3NF vs Star)
│   ├── business_partner_memo.md    # 2-page Amazon-style Business Partner Decision Memo
│   ├── incident_runbook.md         # DLQ spike & partition backfill troubleshooting runbook
│   └── security_billing_hardening.md # Zero-spend & defense-in-depth architecture notes
└── tests/                          # PySpark, DE lakehouse, modeling, diagnostics, API & security pytest suite
```

## Quickstart

### 1. Local Python & PySpark Setup (`uv`)

Requires **Java 17** and **uv**.

```bash
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -e ".[dev]"

# Generate REES46-schema clickstream events (28 days)
.venv/bin/python -m spark_jobs.data_generator --rows 1200000 --days 28

# Run full PySpark ingestion -> data contracts -> sessionization -> modeling -> diagnostics
.venv/bin/python -m modeling.pipeline_runner

# Run Spark optimization benchmarks & controlled fault-injection evaluation
.venv/bin/python -m spark_jobs.benchmark_optimizations
.venv/bin/python -m diagnostics.fault_injector --ci-check

# Run full pytest & lint checks
.venv/bin/pytest
.venv/bin/ruff check spark_jobs modeling diagnostics app ingestion benchmarks infra tests
```

### 2. Multi-Worker Docker Spark Cluster & PostgreSQL 16

```bash
docker compose up --build -d
# Spark Master UI: http://localhost:8080
# Workers UI:      http://localhost:8081 , http://localhost:8082
# FastAPI Docs:    http://localhost:8000/docs
```

### 3. Interactive Triage Workbench (FastAPI + Next.js 16)

```bash
# Terminal 1: FastAPI backend
.venv/bin/uvicorn app.api:app --reload --port 8000

# Terminal 2: Next.js frontend
cd app/frontend && npm install && npm run dev
# Open http://localhost:3000
```

## License

MIT — see [LICENSE](LICENSE).
