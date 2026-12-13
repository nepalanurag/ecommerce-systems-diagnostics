# Business Partner Decision Memo: Automated Funnel & Systems-Change Diagnostics

**To:** VP of Retail Operations, Core Shopping Experience & Data Engineering Leads  
**From:** Analytics & Systems Diagnostics Engineering  
**Date:** December 11, 2026  
**Subject:** Separating Telemetry Bugs from Checkout Regressions Across 1.16M+ Clickstream Events

---

## 1. Executive Summary & Decision Requested

Retail teams currently lose hours investigating apparent conversion-rate drops that turn out to be upstream logging bugs, while genuine checkout regressions localized to high-value price tiers are masked inside aggregate sitewide conversion metrics. 

We deployed the **Distributed Funnel & Systems-Change Diagnostics Platform** (`ecommerce-systems-diagnostics`) across a 28-day REES46-schema clickstream window (**2,427,473 raw events**, **1,288,475 reconstructed user sessions** processed in PySpark). The system pairs **automated data-contract gates**, **slice-level split-conformal baseline models**, and **Benjamini-Hochberg FDR-controlled sequential changepoint detection (CUSUM + PELT)**.

In the current monitoring window (`2026-11-22` to `2026-11-28`), the platform automatically separated **1 critical business checkout outage** from **upstream telemetry anomalies**:
1. **`INC-001` (Critical Business Drop — `electronics|high` & `electronics|luxury`):** Clean telemetry confirmed a localized cart-to-purchase collapse (`CUSUM = 124.43`, `FDR q = 1.0e-14`). Additive waterfall attribution shows **\$574,661.79 in net revenue at risk** driven by **-\$679,023.45 in `cart -> purchase` degradation**, partially offset by +\$34,880.29 in traffic volume and +\$69,791.19 in view-to-cart rate.
2. **`INC-004` (Telemetry Replay Bug — `apparel`):** Data contracts flagged a localized duplicate-event spike (`apparel` exposure **\$17,456.78**) rather than a real checkout loss, preventing an unnecessary escalation to merchandising teams.

**Decision Requested:** Approve moving the automated triage thresholds (`CUSUM h = 6.0`, `BH-FDR alpha = 0.05`, `duplicate_event_rate <= 3%`) into production paging rotation with two-route escalation (Data Engineering for `is_data_bug=true`; Checkout On-Call for clean-telemetry funnel drops).

---

## 2. Pipeline Reliability & Cluster Performance

All clickstream ingestion and session funnel rollups run on PySpark + Spark SQL backed by Hive-style partitioned Parquet (`event_date`, `event_type`) and DuckDB metadata logging (`config_hash: b1ac437e83346d27`).

| Optimization Benchmark | Baseline | Optimized | Measured Speedup | Verification |
| :--- | :---: | :---: | :---: | :--- |
| **Scan & Schema**: Raw CSV `inferSchema` full scan vs. Explicit `StructType` + Hive Partition Pruning (3-day `purchase` query) | 2.943 s | 0.379 s | **-87.12% runtime** | `PartitionFilters` verified in physical plan (`4,663` exact rows matched) |
| **Skewed Aggregation**: Shuffle Join (Broadcast/AQE off) vs. Broadcast Hash Join + 8-way Key Salting + AQE | 1.155 s | 0.514 s | **-55.50% runtime** | `BroadcastExchange` verified (`73` category-brand groups matched) |

Data-contract gates evaluate every batch for schema drift, null spikes (`category_code`, `brand`, `user_session`), negative/invalid prices, and exact duplicate event replays before KPI rollups are promoted.

---

## 3. Baseline Model Calibration & False-Alarm Control

To avoid false alarms from normal diurnal traffic curves and weekend lift, we evaluated 3-fold expanding-window walk-forward hourly forecasts across `(category_l1, price_tier)` slices using strictly causal 24-hour lags and 72-hour rolling means, comparing a Regularized GLM (`Ridge` for conversion rate / `PoissonRegressor` for revenue per session) against `LightGBM 4.7.0` with per-slice **90% split-conformal prediction intervals**:

| Target KPI | Model | Walk-Forward RMSE | MAE | 90% Conformal Coverage |
| :--- | :--- | :---: | :---: | :---: |
| `session_conversion_rate` | **Regularized GLM** | **0.0663** | **0.0227** | **90.5%** |
| `session_conversion_rate` | LightGBM | 0.0687 | 0.0246 | 90.3% |
| `revenue_per_session` | **Poisson GLM** | **\$27.21** | **\$6.28** | **90.1%** |
| `revenue_per_session` | LightGBM | \$27.85 | \$5.90 | 91.1% |

Using post-stopping-time residual inference (`z` strictly after CUSUM trigger) with Benjamini-Hochberg FDR control across **133 category-brand-tier daily slices** (`13` flagged) eliminates multiple-testing false discoveries.

---

## 4. Controlled Fault-Injection & Flash-Sale Stress Benchmark

Before recommending operational paging, we evaluated three detection architectures across a 15-incident adversarial benchmark (**severe checkout drops**, **subtle -22% checkout drifts**, **duplicate-view telemetry replays**, **missing `category_code` schema drops**, and **pricing/mix shifts**) plus clean **+85% flash-sale promo surge** controls:

| Detector Architecture | Precision | Recall | F1 | False-Alarm Rate (/ slice-week) | MTTD (hrs) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Naive Static 2-Sigma (`\|z\| > 2.2`) | 3.7% | 40.0% | 0.068 | 1.17 | 11.83 h |
| Uncalibrated Sequential CUSUM (`h = 4.0`) | 11.5% | 100.0% | 0.206 | 0.98 | 10.53 h |
| **Split-Conformal + Post-Stopping CUSUM + BH-FDR** | **83.3%** | **100.0%** | **0.909** | **0.14** | **15.87 h** |

- **Root-Cause Classification Accuracy:** `100.0%` across all detected faults (`15 TP`, `3 FP`, `0 FN`) — achieving a **7x reduction in false alarms** during flash-sale promo surges compared to uncalibrated CUSUM.

### Operational Triage Playbook

| Incident Class | Trigger Signal | Paging Owner | Immediate Action | Revenue Impact |
| :--- | :--- | :--- | :--- | :--- |
| **Telemetry Replay / Null Spike** (`is_data_bug=true`) | `duplicate_event_rate >= 8%` or `missing_category_rate >= 25%` | Data Platform On-Call | Quarantine affected partitions, deduplicate replay keys, suppress business conversion alerts | Protects partner trust; prevents false merchandising rollbacks |
| **Localized Checkout Drop** (`is_data_bug=false`) | Clean contracts + `CUSUM h > 6.0` + `FDR q <= 0.05` + `cart_to_purchase` waterfall < 0 | Checkout & Payments On-Call | Inspect payment gateway / checkout service deploys scoped to affected `(category, price_tier)` | **\$574,661.79** exposed in `INC-001` (`electronics|high, luxury`); fast detection limits multi-day loss |
| **Pricing / Tier Mix Shift** | Clean contracts + `avg_price` shift >= 15% + conversion drop | Pricing & Merchandising | Audit automated repricing rules and promo elasticity in affected tier | Quantifies AOV vs. conversion trade-off via exact waterfall |

---

## 5. Next Steps (30-Day Rollout)

1. **Connect Live REES46 / Production Kafka Sink:** Point `spark_jobs/ingest_partition.py` at the production hourly landing bucket via `docker-compose.yml` (1 Spark Master + 2 Workers).
2. **Enable Automated CI/Scheduled Scoring:** Run `modeling.pipeline_runner` on an hourly cron/GitHub Actions schedule logging `config_hash` and drift metrics to DuckDB.
3. **Adopt the Triage Workbench (`app/frontend`):** Business partners inspect active incidents, click any slice to view conformal intervals, and export waterfall attribution before opening engineering tickets.
