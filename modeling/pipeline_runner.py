"""Automated end-to-end pipeline runner: ingest -> contracts -> sessionize -> model -> diagnostics -> DuckDB."""

from __future__ import annotations

import argparse
import hashlib
import json
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path

import duckdb
import pandas as pd

from diagnostics.changepoint_fdr import (
    screen_daily_brand_slices_with_fdr,
    screen_slices_with_fdr,
)
from diagnostics.root_cause import build_ranked_incident_cards
from modeling.baseline_models import train_and_score_baselines
from spark_jobs.config import ARTIFACTS_DIR, DB_PATH, PARQUET_DIR, RAW_DIR, ROLLUPS_DIR
from spark_jobs.ingest_partition import ingest_raw_to_parquet
from spark_jobs.sessionize_funnel import run_sessionization_rollups
from spark_jobs.spark_session import get_spark_session


def compute_config_hash(config: dict[str, object]) -> str:
    """Compute a reproducible SHA-256 hash of pipeline configuration parameters."""
    encoded = json.dumps(config, sort_keys=True).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()[:16]


def run_pipeline(
    skip_spark: bool = False,
    train_days: int = 16,
    cal_days: int = 5,
    fdr_alpha: float = 0.05,
    cusum_k: float = 0.5,
    cusum_h: float = 6.0,
    db_path: Path = DB_PATH,
    artifacts_dir: Path = ARTIFACTS_DIR,
) -> dict[str, object]:
    """Execute the full automated diagnostics pipeline and log run history."""
    cfg = {
        "train_days": train_days,
        "cal_days": cal_days,
        "fdr_alpha": fdr_alpha,
        "cusum_k": cusum_k,
        "cusum_h": cusum_h,
        "conformal_alpha": 0.10,
    }
    config_hash = compute_config_hash(cfg)
    run_id = f"run-{datetime.now(UTC).strftime('%Y%m%dT%H%M%SZ')}-{config_hash[:6]}"

    spark_summary: dict[str, object] = {}
    if not skip_spark:
        spark = get_spark_session("automated-diagnostics-pipeline")
        try:
            ingest_res = ingest_raw_to_parquet(spark, raw_dir=RAW_DIR, parquet_dir=PARQUET_DIR, run_contracts=True)
            rollup_res = run_sessionization_rollups(
                spark, parquet_dir=PARQUET_DIR, rollups_dir=ROLLUPS_DIR, db_path=db_path
            )
            spark_summary = {"ingest": ingest_res, "rollups": rollup_res}
        finally:
            spark.stop()

    con = duckdb.connect(str(db_path))
    try:
        hourly_df = con.execute("SELECT * FROM kpi_hourly_slice").df()
        tables = {r[0] for r in con.execute("SHOW TABLES").fetchall()}
        daily_brand_df = (
            con.execute("SELECT * FROM kpi_daily_brand_slice").df()
            if "kpi_daily_brand_slice" in tables
            else pd.DataFrame()
        )
    finally:
        con.close()

    model_res = train_and_score_baselines(hourly_df, train_days=train_days, cal_days=cal_days, alpha=0.10)
    scored_df: pd.DataFrame = model_res["scored_df"]

    cp_results = screen_slices_with_fdr(
        scored_df,
        metric_col="session_conversion_rate_z",
        alpha=fdr_alpha,
        cusum_k=cusum_k,
        cusum_h=cusum_h,
    )
    brand_results = screen_daily_brand_slices_with_fdr(
        daily_brand_df,
        cal_end_date=model_res["drift_summary"]["calibration_end_date"],
        alpha=fdr_alpha,
    )
    incident_cards = build_ranked_incident_cards(scored_df, cp_results)

    # Persist outputs to DuckDB & JSON artifacts
    artifacts_dir.mkdir(parents=True, exist_ok=True)
    cards_dicts = [asdict(c) for c in incident_cards]
    cp_dicts = [asdict(r) for r in cp_results]
    brand_dicts = [asdict(b) for b in brand_results]

    con = duckdb.connect(str(db_path))
    try:
        con.register("scored_view", scored_df)
        con.execute("CREATE OR REPLACE TABLE scored_hourly_kpis AS SELECT * FROM scored_view")

        con.execute(
            """
            CREATE TABLE IF NOT EXISTS pipeline_runs (
                run_id VARCHAR,
                run_timestamp VARCHAR,
                config_hash VARCHAR,
                monitoring_rows BIGINT,
                calibration_z_mean DOUBLE,
                monitoring_z_mean DOUBLE,
                incidents_flagged INTEGER,
                total_revenue_at_risk_usd DOUBLE,
                benchmarks_json VARCHAR
            )
            """
        )
        total_risk = round(sum(c.revenue_at_risk_usd for c in incident_cards), 2)
        drift = model_res["drift_summary"]
        con.execute(
            "INSERT INTO pipeline_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                run_id,
                datetime.now(UTC).isoformat(),
                config_hash,
                drift["monitoring_rows"],
                drift["calibration_z_mean"],
                drift["monitoring_z_mean"],
                len(incident_cards),
                total_risk,
                json.dumps(model_res["benchmarks"]),
            ],
        )

        con.execute(
            """
            CREATE OR REPLACE TABLE incident_cards (
                incident_id VARCHAR,
                classification VARCHAR,
                is_data_bug BOOLEAN,
                severity VARCHAR,
                title VARCHAR,
                onset_timestamp VARCHAR,
                detected_timestamp VARCHAR,
                min_fdr_q_value DOUBLE,
                max_cusum_stat DOUBLE,
                revenue_at_risk_usd DOUBLE,
                payload_json VARCHAR
            )
            """
        )
        if incident_cards:
            con.executemany(
                "INSERT INTO incident_cards VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    (
                        c.incident_id,
                        c.classification,
                        c.is_data_bug,
                        c.severity,
                        c.title,
                        c.onset_timestamp,
                        c.detected_timestamp,
                        c.min_fdr_q_value,
                        c.max_cusum_stat,
                        c.revenue_at_risk_usd,
                        json.dumps(asdict(c)),
                    )
                    for c in incident_cards
                ],
            )
    finally:
        con.close()

    summary_payload = {
        "run_id": run_id,
        "config_hash": config_hash,
        "spark_summary": spark_summary,
        "model_benchmarks": model_res["benchmarks"],
        "drift_summary": model_res["drift_summary"],
        "fdr_flagged_slices": [c for c in cp_dicts if c["fdr_significant"]],
        "all_slices_screening": cp_dicts,
        "brand_slices_screening": brand_dicts,
        "incident_cards": cards_dicts,
    }
    (artifacts_dir / "latest_pipeline_run.json").write_text(json.dumps(summary_payload, indent=2))
    return summary_payload


def main() -> None:
    parser = argparse.ArgumentParser(description="Run full PySpark -> Baseline -> Diagnostics pipeline.")
    parser.add_argument("--skip-spark", action="store_true", help="Reuse existing DuckDB rollups.")
    parser.add_argument("--train-days", type=int, default=16)
    parser.add_argument("--cal-days", type=int, default=5)
    args = parser.parse_args()

    res = run_pipeline(skip_spark=args.skip_spark, train_days=args.train_days, cal_days=args.cal_days)
    print(
        json.dumps(
            {
                "run_id": res["run_id"],
                "config_hash": res["config_hash"],
                "model_benchmarks": res["model_benchmarks"],
                "drift_summary": res["drift_summary"],
                "incidents": [
                    {
                        "id": c["incident_id"],
                        "title": c["title"],
                        "is_data_bug": c["is_data_bug"],
                        "revenue_at_risk_usd": c["revenue_at_risk_usd"],
                    }
                    for c in res["incident_cards"]
                ],
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
