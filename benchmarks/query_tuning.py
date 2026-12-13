"""Measure before/after SQL EXPLAIN ANALYZE performance across 5 lakehouse & warehouse queries."""

from __future__ import annotations

import json
import time
from datetime import UTC, datetime
from pathlib import Path

import duckdb

from ingestion.lakehouse_storage import LAKE_DIR
from spark_jobs.config import ARTIFACTS_DIR, DB_PATH, PARQUET_DIR

BENCHMARKS_MD_PATH = Path(__file__).resolve().parent / "query_tuning.md"


def _run_timed(con: duckdb.DuckDBPyConnection, sql: str, runs: int = 3) -> tuple[float, int, str]:
    """Execute SQL multiple times, return median ms, row count, and EXPLAIN ANALYZE plan."""
    timings_ms: list[float] = []
    row_count = 0
    for _ in range(runs):
        t0 = time.perf_counter()
        rows = con.execute(sql).fetchall()
        timings_ms.append((time.perf_counter() - t0) * 1000.0)
        row_count = len(rows)

    plan_rows = con.execute(f"EXPLAIN ANALYZE {sql}").fetchall()
    plan_text = "\n".join(str(r[1]) for r in plan_rows if len(r) > 1)
    timings_ms.sort()
    return round(timings_ms[len(timings_ms) // 2], 2), row_count, plan_text


def run_query_tuning_benchmarks(
    db_path: Path = DB_PATH,
    parquet_dir: Path = PARQUET_DIR,
    lake_dir: Path = LAKE_DIR,
    artifacts_dir: Path = ARTIFACTS_DIR,
    md_path: Path = BENCHMARKS_MD_PATH,
) -> dict[str, object]:
    """Benchmark 5 slow vs optimized SQL queries with EXPLAIN ANALYZE verification."""
    con = duckdb.connect(str(db_path), read_only=True)
    raw_json_glob = str(lake_dir / "raw" / "order_logs" / "dt=*" / "orders.jsonl")
    curated_parquet_glob = str(lake_dir / "curated" / "orders_enriched" / "**" / "*.parquet")
    events_parquet_glob = str(parquet_dir / "**" / "*.parquet")

    cases = [
        {
            "id": "Q1",
            "title": "Query-Time JSON Parsing vs. Curated Partitioned Parquet Projection",
            "why_slow": "Parsing raw NDJSON payloads and extracting $.payment.latency_ms at query time scans every byte.",
            "optimization": "Query pre-flattened Hive-partitioned Parquet with dt partition pruning and columnar projection.",
            "before_sql": f"""
                SELECT category_l1, COUNT(*) AS orders, ROUND(AVG(CAST(payment.latency_ms AS DOUBLE)), 2) AS avg_lat
                FROM read_json_auto('{raw_json_glob}')
                WHERE strftime(event_ts, '%Y-%m-%d') >= '2026-11-22'
                GROUP BY category_l1
                ORDER BY orders DESC
            """,
            "after_sql": f"""
                SELECT category_l1, COUNT(*) AS orders, ROUND(AVG(payment_latency_ms), 2) AS avg_lat
                FROM read_parquet('{curated_parquet_glob}', hive_partitioning=true)
                WHERE dt >= DATE '2026-11-22'
                GROUP BY category_l1
                ORDER BY orders DESC
            """,
        },
        {
            "id": "Q2",
            "title": "Non-SARGable Date Filter vs. Hive Partition Pruning (2.43M Events)",
            "why_slow": "Wrapping event_time in strftime() prevents Hive partition pruning across event_date and event_type.",
            "optimization": "Filter directly on Hive partition keys (event_date, event_type) for partition pruning.",
            "before_sql": f"""
                SELECT category_l1, COUNT(*) AS purchases, ROUND(SUM(price), 2) AS rev
                FROM read_parquet('{events_parquet_glob}', hive_partitioning=true)
                WHERE strftime(event_time, '%Y-%m-%d') = '2026-11-27' AND event_type = 'purchase'
                GROUP BY category_l1
                ORDER BY rev DESC
            """,
            "after_sql": f"""
                SELECT category_l1, COUNT(*) AS purchases, ROUND(SUM(price), 2) AS rev
                FROM read_parquet('{events_parquet_glob}', hive_partitioning=true)
                WHERE event_date = DATE '2026-11-27' AND event_type = 'purchase'
                GROUP BY category_l1
                ORDER BY rev DESC
            """,
        },
        {
            "id": "Q3",
            "title": "Correlated Self-Join Rolling 7-Day Revenue vs. Single-Pass Window Function",
            "why_slow": "Inequality self-join computes O(N^2) range comparisons per category_l1 and price_tier.",
            "optimization": "Pre-aggregate daily revenue once and compute rolling 7-day sums in a single O(N) window pass.",
            "before_sql": """
                WITH daily AS (
                    SELECT event_date, category_l1, price_tier, SUM(total_revenue_usd) AS rev
                    FROM main_star.fact_sessions
                    GROUP BY 1, 2, 3
                )
                SELECT d1.event_date, d1.category_l1, d1.price_tier, SUM(d2.rev) AS roll_7d_rev
                FROM daily d1
                JOIN daily d2
                  ON d1.category_l1 = d2.category_l1
                 AND d1.price_tier = d2.price_tier
                 AND d2.event_date BETWEEN d1.event_date - INTERVAL 6 DAY AND d1.event_date
                GROUP BY 1, 2, 3
                ORDER BY 1, 2, 3
            """,
            "after_sql": """
                WITH daily AS (
                    SELECT event_date, category_l1, price_tier, SUM(total_revenue_usd) AS rev
                    FROM main_star.fact_sessions
                    GROUP BY 1, 2, 3
                )
                SELECT
                    event_date,
                    category_l1,
                    price_tier,
                    SUM(rev) OVER (
                        PARTITION BY category_l1, price_tier
                        ORDER BY event_date
                        ROWS BETWEEN 6 PRECEDING AND CURRENT ROW
                    ) AS roll_7d_rev
                FROM daily
                ORDER BY 1, 2, 3
            """,
        },
        {
            "id": "Q4",
            "title": "3NF Multi-Way Join vs. Dimensional Star Schema Reporting",
            "why_slow": "Joining normalized orders, users, and runtime date parsing adds join/expression overhead per BI query.",
            "optimization": "Query pre-modeled Star Schema (fact_orders + dim_date + dim_users) with surrogate keys.",
            "before_sql": """
                SELECT
                    dayofweek(o.order_dt::DATE) IN (0, 6) AS is_weekend,
                    o.category_l1,
                    COUNT(*) AS orders,
                    ROUND(SUM(o.amount_usd), 2) AS gmv
                FROM main_norm_3nf.nf_orders o
                JOIN main_norm_3nf.nf_users u ON o.user_id = u.user_id
                WHERE o.payment_status = 'captured'
                GROUP BY 1, 2
                ORDER BY 1, 4 DESC
            """,
            "after_sql": """
                SELECT
                    d.is_weekend,
                    f.category_l1,
                    COUNT(*) AS orders,
                    ROUND(SUM(f.amount_usd), 2) AS gmv
                FROM main_star.fact_orders f
                JOIN main_star.dim_date d ON f.date_key = d.date_key
                WHERE f.payment_status = 'captured'
                GROUP BY 1, 2
                ORDER BY 1, 4 DESC
            """,
        },
        {
            "id": "Q5",
            "title": "Raw 2.43M-Event Distinct Session Scan vs. Star Fact Rollup",
            "why_slow": "Recomputing COUNT(DISTINCT user_session) over raw Parquet scans millions of rows for executive KPIs.",
            "optimization": "Serve executive funnel KPIs directly from curated main_star.fact_sessions.",
            "before_sql": f"""
                SELECT
                    category_l1,
                    COUNT(DISTINCT user_session) AS sessions,
                    ROUND(SUM(CASE WHEN event_type = 'purchase' THEN price ELSE 0 END), 2) AS rev
                FROM read_parquet('{events_parquet_glob}', hive_partitioning=true)
                GROUP BY category_l1
                ORDER BY rev DESC
            """,
            "after_sql": """
                SELECT
                    category_l1,
                    SUM(sessions) AS sessions,
                    ROUND(SUM(total_revenue_usd), 2) AS rev
                FROM main_star.fact_sessions
                GROUP BY category_l1
                ORDER BY rev DESC
            """,
        },
    ]

    results = []
    try:
        for case in cases:
            before_ms, before_rows, before_plan = _run_timed(con, case["before_sql"])
            after_ms, after_rows, after_plan = _run_timed(con, case["after_sql"])
            speedup_pct = round(((before_ms - after_ms) / before_ms * 100.0) if before_ms > 0 else 0.0, 2)
            results.append(
                {
                    "id": case["id"],
                    "title": case["title"],
                    "why_slow": case["why_slow"],
                    "optimization": case["optimization"],
                    "before_ms": before_ms,
                    "after_ms": after_ms,
                    "speedup_pct": speedup_pct,
                    "before_rows": before_rows,
                    "after_rows": after_rows,
                    "before_plan_excerpt": "\n".join(before_plan.splitlines()[:18]),
                    "after_plan_excerpt": "\n".join(after_plan.splitlines()[:18]),
                }
            )
    finally:
        con.close()

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "engine": f"DuckDB {duckdb.__version__}",
        "queries": results,
    }
    artifacts_dir.mkdir(parents=True, exist_ok=True)
    (artifacts_dir / "query_tuning.json").write_text(json.dumps(report, indent=2))
    _write_markdown_report(report, md_path)
    return report


def _write_markdown_report(report: dict[str, object], md_path: Path) -> None:
    lines = [
        "# SQL Query Performance Tuning Report (`EXPLAIN ANALYZE`)",
        "",
        f"Measured against {report['engine']} on the 2.43M-event lakehouse & dbt star schema.",
        "",
        "| Query | Optimization | Before (ms) | After (ms) | Speedup |",
        "| :--- | :--- | ---: | ---: | ---: |",
    ]
    for q in report["queries"]:  # type: ignore[attr-defined]
        lines.append(
            f"| **{q['id']}**: {q['title']} | {q['optimization']} | {q['before_ms']} | {q['after_ms']} | **-{q['speedup_pct']}%** |"
        )
    lines.append("")
    for q in report["queries"]:  # type: ignore[attr-defined]
        lines.extend(
            [
                f"## {q['id']}. {q['title']}",
                f"- **Bottleneck:** {q['why_slow']}",
                f"- **Fix:** {q['optimization']}",
                f"- **Measured Latency:** `{q['before_ms']} ms` -> `{q['after_ms']} ms` (**-{q['speedup_pct']}%**)",
                "",
                "<details><summary>EXPLAIN ANALYZE (Optimized Plan Excerpt)</summary>",
                "",
                "```text",
                q["after_plan_excerpt"],
                "```",
                "",
                "</details>",
                "",
            ]
        )
    md_path.write_text("\n".join(lines), encoding="utf-8")


def main() -> None:
    report = run_query_tuning_benchmarks()
    print(
        json.dumps(
            [
                {
                    "id": q["id"],
                    "before_ms": q["before_ms"],
                    "after_ms": q["after_ms"],
                    "speedup_pct": q["speedup_pct"],
                }
                for q in report["queries"]  # type: ignore[index]
            ],
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
