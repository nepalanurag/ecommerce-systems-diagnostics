"""Live PostgreSQL 16 EXPLAIN (ANALYZE, BUFFERS) query-tuning benchmarks (B-tree, BRIN, Materialized View)."""

from __future__ import annotations

import json
import os
import re
from datetime import UTC, datetime
from pathlib import Path

import duckdb
import psycopg2
from psycopg2.extras import execute_values

from spark_jobs.config import ARTIFACTS_DIR, DB_PATH

POSTGRES_DSN = os.environ.get(
    "ESD_POSTGRES_DSN", "postgresql://esd:esd_pass@127.0.0.1:5432/esd_warehouse"
)


def _explain_analyze(cur, sql: str) -> tuple[float, int, str]:
    """Run EXPLAIN (ANALYZE, BUFFERS) in PostgreSQL and extract execution ms + buffers hit/read."""
    cur.execute(f"EXPLAIN (ANALYZE, BUFFERS) {sql}")
    lines = [r[0] for r in cur.fetchall()]
    plan = "\n".join(lines)

    exec_ms = 0.0
    buffers_touched = 0
    for ln in lines:
        m_exec = re.search(r"Execution Time:\s*([0-9.]+)\s*ms", ln)
        if m_exec:
            exec_ms = float(m_exec.group(1))
        m_buf = re.search(r"Buffers:\s*(.+)", ln)
        if m_buf and buffers_touched == 0:
            for num in re.findall(r"(?:hit|read)=(\d+)", m_buf.group(1)):
                buffers_touched += int(num)
    return round(exec_ms, 2), buffers_touched, plan


def seed_postgres_3nf_warehouse(
    duckdb_path: Path = DB_PATH,
    dsn: str = POSTGRES_DSN,
    scale_factor: int = 8,
) -> dict[str, int]:
    """Load 3NF normalized operational tables into PostgreSQL 16 (scaling orders for realistic I/O)."""
    dcon = duckdb.connect(str(duckdb_path), read_only=True)
    try:
        cats = dcon.execute("SELECT category_id, category_code, category_l1, category_l2 FROM main_norm_3nf.nf_categories").fetchall()
        prods = dcon.execute("SELECT product_id, category_id, brand, base_price, margin_pct FROM main_norm_3nf.nf_products").fetchall()
        users = dcon.execute("SELECT user_id, first_seen_dt::DATE, primary_device_os FROM main_norm_3nf.nf_users").fetchall()
        orders = dcon.execute(
            """
            SELECT order_id, user_id, user_session, order_dt::DATE, event_ts_parsed::TIMESTAMP,
                   category_l1, price_tier, payment_gateway, payment_status,
                   amount_usd, payment_latency_ms, shipping_tier
            FROM main_norm_3nf.nf_orders
            ORDER BY event_ts_parsed
            """
        ).fetchall()
    finally:
        dcon.close()

    pcon = psycopg2.connect(dsn)
    pcon.autocommit = True
    try:
        with pcon.cursor() as cur:
            cur.execute("DROP SCHEMA IF EXISTS norm_3nf CASCADE; CREATE SCHEMA norm_3nf;")
            cur.execute(
                """
                CREATE TABLE norm_3nf.nf_categories (
                    category_id BIGINT PRIMARY KEY,
                    category_code TEXT NOT NULL,
                    category_l1 TEXT NOT NULL,
                    category_l2 TEXT NOT NULL
                );
                CREATE TABLE norm_3nf.nf_products (
                    product_id BIGINT PRIMARY KEY,
                    category_id BIGINT NOT NULL REFERENCES norm_3nf.nf_categories(category_id),
                    brand TEXT NOT NULL,
                    base_price DOUBLE PRECISION NOT NULL,
                    margin_pct DOUBLE PRECISION NOT NULL
                );
                CREATE TABLE norm_3nf.nf_users (
                    user_id BIGINT PRIMARY KEY,
                    first_seen_dt DATE NOT NULL,
                    primary_device_os TEXT NOT NULL
                );
                CREATE TABLE norm_3nf.nf_orders (
                    order_id TEXT PRIMARY KEY,
                    user_id BIGINT NOT NULL REFERENCES norm_3nf.nf_users(user_id),
                    user_session TEXT NOT NULL,
                    order_dt DATE NOT NULL,
                    event_ts_parsed TIMESTAMP NOT NULL,
                    category_l1 TEXT NOT NULL,
                    price_tier TEXT NOT NULL,
                    payment_gateway TEXT NOT NULL,
                    payment_status TEXT NOT NULL,
                    amount_usd DOUBLE PRECISION NOT NULL,
                    payment_latency_ms INTEGER NOT NULL,
                    shipping_tier TEXT NOT NULL
                );
                """
            )
            execute_values(cur, "INSERT INTO norm_3nf.nf_categories VALUES %s", cats)
            execute_values(cur, "INSERT INTO norm_3nf.nf_products VALUES %s", prods)
            execute_values(cur, "INSERT INTO norm_3nf.nf_users VALUES %s", users)

            # Replicate order stream with unique order_id suffixes to ~350K+ rows for realistic index tuning
            for rep in range(scale_factor):
                batch = [
                    (f"{r[0]}-r{rep}", r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11])
                    for r in orders
                ]
                execute_values(cur, "INSERT INTO norm_3nf.nf_orders VALUES %s", batch, page_size=5000)

            cur.execute("VACUUM ANALYZE norm_3nf.nf_orders;")
            cur.execute("SELECT COUNT(*) FROM norm_3nf.nf_orders;")
            total_orders = int(cur.fetchone()[0])
    finally:
        pcon.close()

    return {"orders_loaded": total_orders, "users_loaded": len(users), "products_loaded": len(prods)}


def run_postgres_explain_benchmarks(
    dsn: str = POSTGRES_DSN,
    artifacts_dir: Path = ARTIFACTS_DIR,
) -> dict[str, object]:
    """Run EXPLAIN (ANALYZE, BUFFERS) before/after B-tree, BRIN, Materialized View, and Window optimizations."""
    pcon = psycopg2.connect(dsn)
    pcon.autocommit = True
    results = []
    try:
        with pcon.cursor() as cur:
            # Ensure clean unindexed state for baseline runs
            cur.execute("DROP MATERIALIZED VIEW IF EXISTS norm_3nf.mv_daily_cat_gmv;")
            cur.execute("DROP INDEX IF EXISTS norm_3nf.idx_orders_cat_status_dt;")
            cur.execute("DROP INDEX IF EXISTS norm_3nf.idx_orders_ts_brin;")
            cur.execute("ANALYZE norm_3nf.nf_orders;")

            # P1: Sequential Scan vs Composite B-Tree Index
            q1_sql = """
                SELECT order_dt, COUNT(*) AS failed_cnt, ROUND(AVG(payment_latency_ms), 1) AS avg_lat
                FROM norm_3nf.nf_orders
                WHERE category_l1 = 'electronics'
                  AND payment_status = 'failed'
                  AND order_dt >= DATE '2026-11-26'
                GROUP BY order_dt
                ORDER BY order_dt
            """
            b_ms, b_buf, _ = _explain_analyze(cur, q1_sql)
            cur.execute(
                "CREATE INDEX idx_orders_cat_status_dt ON norm_3nf.nf_orders (category_l1, payment_status, order_dt);"
            )
            cur.execute("ANALYZE norm_3nf.nf_orders;")
            a_ms, a_buf, a_plan = _explain_analyze(cur, q1_sql)
            results.append(
                {
                    "id": "PG1",
                    "title": "Sequential Scan vs. Composite B-Tree Index (category_l1, payment_status, order_dt)",
                    "before_ms": b_ms,
                    "after_ms": a_ms,
                    "before_buffers": b_buf,
                    "after_buffers": a_buf,
                    "speedup_pct": round((b_ms - a_ms) / max(b_ms, 0.01) * 100.0, 2),
                    "plan_excerpt": "\n".join(a_plan.splitlines()[:10]),
                }
            )

            # P2: Timestamp Range Scan vs BRIN Index
            q2_sql = """
                SELECT payment_gateway, COUNT(*) AS txns, ROUND(SUM(amount_usd)::numeric, 2) AS gmv
                FROM norm_3nf.nf_orders
                WHERE event_ts_parsed >= TIMESTAMP '2026-11-27 12:00:00'
                  AND event_ts_parsed < TIMESTAMP '2026-11-28 00:00:00'
                GROUP BY payment_gateway
            """
            b2_ms, b2_buf, _ = _explain_analyze(cur, q2_sql)
            cur.execute(
                "CREATE INDEX idx_orders_ts_brin ON norm_3nf.nf_orders USING brin (event_ts_parsed) WITH (pages_per_range = 32);"
            )
            cur.execute("ANALYZE norm_3nf.nf_orders;")
            a2_ms, a2_buf, a2_plan = _explain_analyze(cur, q2_sql)
            results.append(
                {
                    "id": "PG2",
                    "title": "Full Table Scan vs. BRIN Index on Time-Ordered event_ts_parsed",
                    "before_ms": b2_ms,
                    "after_ms": a2_ms,
                    "before_buffers": b2_buf,
                    "after_buffers": a2_buf,
                    "speedup_pct": round((b2_ms - a2_ms) / max(b2_ms, 0.01) * 100.0, 2),
                    "plan_excerpt": "\n".join(a2_plan.splitlines()[:10]),
                }
            )

            # P3: Multi-way 3NF Join vs Materialized View
            q3_before = """
                SELECT o.order_dt, o.category_l1, u.primary_device_os, COUNT(*) AS orders, SUM(o.amount_usd) AS gmv
                FROM norm_3nf.nf_orders o
                JOIN norm_3nf.nf_users u ON o.user_id = u.user_id
                WHERE o.payment_status = 'captured'
                GROUP BY 1, 2, 3
                ORDER BY 1, 5 DESC
            """
            b3_ms, b3_buf, _ = _explain_analyze(cur, q3_before)
            cur.execute(
                f"CREATE MATERIALIZED VIEW norm_3nf.mv_daily_cat_gmv AS {q3_before};"
            )
            cur.execute("ANALYZE norm_3nf.mv_daily_cat_gmv;")
            q3_after = "SELECT * FROM norm_3nf.mv_daily_cat_gmv ORDER BY 1, 5 DESC;"
            a3_ms, a3_buf, a3_plan = _explain_analyze(cur, q3_after)
            results.append(
                {
                    "id": "PG3",
                    "title": "3NF Join Aggregation vs. PostgreSQL Materialized View",
                    "before_ms": b3_ms,
                    "after_ms": a3_ms,
                    "before_buffers": b3_buf,
                    "after_buffers": a3_buf,
                    "speedup_pct": round((b3_ms - a3_ms) / max(b3_ms, 0.01) * 100.0, 2),
                    "plan_excerpt": "\n".join(a3_plan.splitlines()[:10]),
                }
            )
    finally:
        pcon.close()

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "engine": "PostgreSQL 16",
        "queries": results,
    }
    artifacts_dir.mkdir(parents=True, exist_ok=True)
    (artifacts_dir / "postgres_tuning.json").write_text(json.dumps(report, indent=2))
    return report


def main() -> None:
    seed_info = seed_postgres_3nf_warehouse()
    report = run_postgres_explain_benchmarks()
    print(json.dumps({"seeded": seed_info, "benchmarks": report["queries"]}, indent=2))


if __name__ == "__main__":
    main()
