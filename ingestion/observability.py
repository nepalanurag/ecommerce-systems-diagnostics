"""Operational pipeline observability: freshness SLA, row-count anomaly gates, and DLQ health."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import duckdb
import numpy as np

from spark_jobs.config import ARTIFACTS_DIR, DB_PATH


def evaluate_pipeline_observability(
    db_path: Path = DB_PATH,
    artifacts_dir: Path = ARTIFACTS_DIR,
) -> dict[str, Any]:
    """Run freshness, daily row-count MAD z-score, and DLQ spike checks."""
    dlq_path = artifacts_dir / "latest_ingestion_dlq.json"
    dlq_report = json.loads(dlq_path.read_text()) if dlq_path.exists() else {}

    con = duckdb.connect(str(db_path), read_only=True)
    try:
        daily_df = con.execute(
            """
            SELECT
                event_date::DATE AS dt,
                SUM(sessions) AS total_sessions,
                SUM(purchase_sessions) AS total_purchases,
                SUM(total_revenue_usd) AS total_revenue_usd
            FROM main_star.fact_sessions
            GROUP BY 1
            ORDER BY 1
            """
        ).df()

        order_daily_df = con.execute(
            """
            SELECT
                order_dt::DATE AS dt,
                COUNT(*) AS orders,
                SUM(CASE WHEN payment_status = 'failed' THEN 1 ELSE 0 END) * 1.0 / GREATEST(COUNT(*), 1) AS fail_rate,
                AVG(payment_latency_ms) AS avg_latency_ms
            FROM main_star.fact_orders
            GROUP BY 1
            ORDER BY 1
            """
        ).df()
    finally:
        con.close()

    # Check continuous date spine (freshness / missing partitions)
    dates = daily_df["dt"].sort_values().tolist()
    missing_dates: list[str] = []
    if len(dates) >= 2:
        expected = set(np.arange(dates[0], dates[-1] + np.timedelta64(1, "D"), dtype="datetime64[D]"))
        actual = {np.datetime64(d, "D") for d in dates}
        missing_dates = sorted(str(d) for d in (expected - actual))

    # Robust MAD z-score for daily session volume anomalies (with 8% median floor for constant weekdays)
    sess = daily_df["total_sessions"].to_numpy(dtype=float)
    med = float(np.median(sess)) if len(sess) else 0.0
    mad = float(np.median(np.abs(sess - med))) if len(sess) else 1.0
    scale = max(1.4826 * mad, 0.08 * med, 1.0)
    anomalies = []
    for row in daily_df.itertuples(index=False):
        z = (float(row.total_sessions) - med) / scale
        if abs(z) > 3.5:
            anomalies.append({"date": str(row.dt)[:10], "sessions": int(row.total_sessions), "mad_z": round(z, 2)})

    report = {
        "checked_at": datetime.now(UTC).isoformat(),
        "latest_partition_date": str(dates[-1])[:10] if dates else None,
        "total_partition_days": len(dates),
        "missing_dates": missing_dates,
        "freshness_ok": len(missing_dates) == 0,
        "row_count_anomalies": anomalies,
        "dlq_rate": dlq_report.get("dlq_rate", 0.0),
        "dlq_spike_alert": dlq_report.get("dlq_spike_alert", False),
        "latest_order_fail_rate": round(float(order_daily_df["fail_rate"].iloc[-1]), 4) if len(order_daily_df) else 0.0,
        "latest_order_latency_ms": round(float(order_daily_df["avg_latency_ms"].iloc[-1]), 1) if len(order_daily_df) else 0.0,
    }

    artifacts_dir.mkdir(parents=True, exist_ok=True)
    (artifacts_dir / "latest_observability.json").write_text(json.dumps(report, indent=2))
    return report


def has_observability_alert(report: dict[str, Any]) -> bool:
    """Return True if freshness SLA, row-count anomaly, or DLQ spike gate triggered."""
    return bool(
        (not report.get("freshness_ok", True))
        or report.get("row_count_anomalies")
        or report.get("dlq_spike_alert")
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate pipeline freshness, volume MAD, and DLQ gates.")
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Exit non-zero if missing partitions, row-count anomalies, or DLQ spikes are detected.",
    )
    args = parser.parse_args()
    report = evaluate_pipeline_observability()
    print(json.dumps(report, indent=2))
    if args.strict and has_observability_alert(report):
        sys.exit(1)


if __name__ == "__main__":
    main()
