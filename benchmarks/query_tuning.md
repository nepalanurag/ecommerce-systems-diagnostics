# SQL Query Performance Tuning Report (`EXPLAIN ANALYZE`)

Measured against DuckDB 2.0.1 on the 2.43M-event lakehouse & dbt star schema.

| Query | Optimization | Before (ms) | After (ms) | Speedup |
| :--- | :--- | ---: | ---: | ---: |
| **Q1**: Query-Time JSON Parsing vs. Curated Partitioned Parquet Projection | Query pre-flattened Hive-partitioned Parquet with dt partition pruning and columnar projection. | 287.23 | 169.95 | **-40.83%** |
| **Q2**: Non-SARGable Date Filter vs. Hive Partition Pruning (2.43M Events) | Filter directly on Hive partition keys (event_date, event_type) for partition pruning. | 34.12 | 28.23 | **-17.26%** |
| **Q3**: Correlated Self-Join Rolling 7-Day Revenue vs. Single-Pass Window Function | Pre-aggregate daily revenue once and compute rolling 7-day sums in a single O(N) window pass. | 9.63 | 7.46 | **-22.53%** |
| **Q4**: 3NF Multi-Way Join vs. Dimensional Star Schema Reporting | Query pre-modeled Star Schema (fact_orders + dim_date + dim_users) with surrogate keys. | 18.57 | 6.43 | **-65.37%** |
| **Q5**: Raw 2.43M-Event Distinct Session Scan vs. Star Fact Rollup | Serve executive funnel KPIs directly from curated main_star.fact_sessions. | 399.46 | 2.16 | **-99.46%** |

## Q1. Query-Time JSON Parsing vs. Curated Partitioned Parquet Projection
- **Bottleneck:** Parsing raw NDJSON payloads and extracting $.payment.latency_ms at query time scans every byte.
- **Fix:** Query pre-flattened Hive-partitioned Parquet with dt partition pruning and columnar projection.
- **Measured Latency:** `287.23 ms` -> `169.95 ms` (**-40.83%**)

<details><summary>EXPLAIN ANALYZE (Optimized Plan Excerpt)</summary>

```text
╭─ Summary ──────────╮
│ Total Time: 0.510s │
│ Data Read:  2.8 MB │
╰────────────────────╯
╭─ Order By ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╮
│ Order By: orders DESC                                                                                                                                                                                                                                                                                                                                                                                        │
│ 6 rows                                                                                                                                                                                                                                                                                                                                                                                                   0µs │
╰───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┬──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯
╭─ Projection ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┴──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╮
│ Projections: category_l1, orders, avg_lat                                                                                                                                                                                                                                                                                                                                                                    │
│ 6 rows                                                                                                                                                                                                                                                                                                                                                                                                   0µs │
╰───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┬──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯
╭─ Hash Group By ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┴──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╮
│ Groups: #0                                                                                                                                                                                                                                                                                                                                                                                                   │
│ Aggregates: count_star(), avg(#1)                                                                                                                                                                                                                                                                                                                                                                            │
│ 6 rows                                                                                                                                                                                                                                                                                                                                                                                                10.0ms │
╰───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┒┎─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯
╭─ Projection ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┚┖─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╮
```

</details>

## Q2. Non-SARGable Date Filter vs. Hive Partition Pruning (2.43M Events)
- **Bottleneck:** Wrapping event_time in strftime() prevents Hive partition pruning across event_date and event_type.
- **Fix:** Filter directly on Hive partition keys (event_date, event_type) for partition pruning.
- **Measured Latency:** `34.12 ms` -> `28.23 ms` (**-17.26%**)

<details><summary>EXPLAIN ANALYZE (Optimized Plan Excerpt)</summary>

```text
╭─ Summary ───────────╮
│ Total Time: 0.0302s │
│ Data Read:  39.0 kB │
╰─────────────────────╯
╭─ Order By ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╮
│ Order By: rev DESC                                                                                                                                                                                        │
│ 6 rows                                                                                                                                                                                                0µs │
╰─────────────────────────────────────────────────────────────────────────────────────────────────────┬─────────────────────────────────────────────────────────────────────────────────────────────────────╯
╭─ Projection ────────────────────────────────────────────────────────────────────────────────────────┴─────────────────────────────────────────────────────────────────────────────────────────────────────╮
│ Projections: category_l1, purchases, rev                                                                                                                                                                  │
│ 6 rows                                                                                                                                                                                                0µs │
╰─────────────────────────────────────────────────────────────────────────────────────────────────────┬─────────────────────────────────────────────────────────────────────────────────────────────────────╯
╭─ Hash Group By ─────────────────────────────────────────────────────────────────────────────────────┴─────────────────────────────────────────────────────────────────────────────────────────────────────╮
│ Groups: #0                                                                                                                                                                                                │
│ Aggregates: count_star(), sum(#1)                                                                                                                                                                         │
│ 6 rows                                                                                                                                                                                                0µs │
╰─────────────────────────────────────────────────────────────────────────────────────────────────────┒┎────────────────────────────────────────────────────────────────────────────────────────────────────╯
╭─ Projection ────────────────────────────────────────────────────────────────────────────────────────┚┖────────────────────────────────────────────────────────────────────────────────────────────────────╮
```

</details>

## Q3. Correlated Self-Join Rolling 7-Day Revenue vs. Single-Pass Window Function
- **Bottleneck:** Inequality self-join computes O(N^2) range comparisons per category_l1 and price_tier.
- **Fix:** Pre-aggregate daily revenue once and compute rolling 7-day sums in a single O(N) window pass.
- **Measured Latency:** `9.63 ms` -> `7.46 ms` (**-22.53%**)

<details><summary>EXPLAIN ANALYZE (Optimized Plan Excerpt)</summary>

```text
╭─ Summary ───────────╮
│ Total Time: 0.0059s │
╰─────────────────────╯
╭─ Projection ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╮
│ Projections:                                                                                                                     │
│ #0, __internal_decompress_string(#1), __internal_decompress_string(#2), #3                                                       │
│ 700 rows                                                                                                                     0µs │
╰─────────────────────────────────────────────────────────────────┬────────────────────────────────────────────────────────────────╯
╭─ Order By ──────────────────────────────────────────────────────┴────────────────────────────────────────────────────────────────╮
│ Order By: event_date ASC, category_l1 ASC, price_tier ASC                                                                        │
│ 700 rows                                                                                                                     0µs │
╰─────────────────────────────────────────────────────────────────┬────────────────────────────────────────────────────────────────╯
╭─ Projection ────────────────────────────────────────────────────┴────────────────────────────────────────────────────────────────╮
│ Projections:                                                                                                                     │
│ #0, __internal_compress_string_uhugeint(#1), __internal_compress_string_ubigint(#2), #3                                          │
│ 700 rows                                                                                                                     0µs │
╰─────────────────────────────────────────────────────────────────┬────────────────────────────────────────────────────────────────╯
╭─ Projection ────────────────────────────────────────────────────┴────────────────────────────────────────────────────────────────╮
```

</details>

## Q4. 3NF Multi-Way Join vs. Dimensional Star Schema Reporting
- **Bottleneck:** Joining normalized orders, users, and runtime date parsing adds join/expression overhead per BI query.
- **Fix:** Query pre-modeled Star Schema (fact_orders + dim_date + dim_users) with surrogate keys.
- **Measured Latency:** `18.57 ms` -> `6.43 ms` (**-65.37%**)

<details><summary>EXPLAIN ANALYZE (Optimized Plan Excerpt)</summary>

```text
╭─ Summary ───────────╮
│ Total Time: 0.0052s │
╰─────────────────────╯
╭─ Projection ─────────────────────────────╮
│ Projections:                             │
│ #0, __internal_decompress_string(#1),    │
│ #2, #3                                   │
│ 12 rows                              0µs │
╰─────────────────────┬────────────────────╯
╭─ Order By ──────────┴────────────────────╮
│ Order By: is_weekend ASC, gmv DESC       │
│ 12 rows                              0µs │
╰─────────────────────┬────────────────────╯
╭─ Projection ────────┴────────────────────╮
│ Projections:                             │
│ #0,                                      │
│ __internal_compress_string_uhugeint(#1), │
│ #2, #3                                   │
```

</details>

## Q5. Raw 2.43M-Event Distinct Session Scan vs. Star Fact Rollup
- **Bottleneck:** Recomputing COUNT(DISTINCT user_session) over raw Parquet scans millions of rows for executive KPIs.
- **Fix:** Serve executive funnel KPIs directly from curated main_star.fact_sessions.
- **Measured Latency:** `399.46 ms` -> `2.16 ms` (**-99.46%**)

<details><summary>EXPLAIN ANALYZE (Optimized Plan Excerpt)</summary>

```text
╭─ Summary ───────────╮
│ Total Time: 0.0038s │
╰─────────────────────╯
╭─ Projection ───────────────────────────────╮
│ Projections:                               │
│ __internal_decompress_string(#0),          │
│ CAST(#1 AS HUGEINT), #2                    │
│ 7 rows                                 0µs │
╰──────────────────────┬─────────────────────╯
╭─ Order By ───────────┴─────────────────────╮
│ Order By: rev DESC                         │
│ 7 rows                                 0µs │
╰──────────────────────┬─────────────────────╯
╭─ Projection ─────────┴─────────────────────╮
│ Projections:                               │
│ __internal_compress_string_uhugeint(#0),   │
│ CAST(#1 AS INTEGER), #2                    │
│ 7 rows                                 0µs │
```

</details>

---

## Live PostgreSQL 16 `EXPLAIN (ANALYZE, BUFFERS)` Benchmarks (358,512 3NF Orders)

| Query | Optimization | Before (ms / buffers) | After (ms / buffers) | Speedup |
| :--- | :--- | :---: | :---: | :---: |
| **PG1** | Sequential Scan -> Composite B-Tree (`category_l1, payment_status, order_dt`) | `8.08 ms` / `6,497` | `1.01 ms` / `578` | **-87.50%** |
| **PG2** | Full Scan -> BRIN Index (`USING brin (event_ts_parsed)`) | `6.96 ms` / `6,399` | `2.15 ms` / `645` | **-69.11%** |
| **PG3** | 3NF Join Aggregation -> Materialized View (`mv_daily_cat_gmv`) | `82.66 ms` / `6,659` | `0.10 ms` / `8` | **-99.88%** |
