"""Clustered PySpark ingestion: Raw CSV -> validated Hive-partitioned Parquet."""

from __future__ import annotations

import argparse
from pathlib import Path

from pyspark.sql import DataFrame, SparkSession, Window
from pyspark.sql import functions as F

from spark_jobs.config import PARQUET_DIR, RAW_DIR, REES46_SCHEMA
from spark_jobs.data_contracts import (
    evaluate_data_contracts,
    evaluate_hourly_telemetry_health,
    persist_contract_report,
)
from spark_jobs.spark_session import get_spark_session


def enrich_clickstream_df(raw_df: DataFrame) -> DataFrame:
    """Derive partition columns, category hierarchy, price tiers, and duplicate markers."""
    cat_clean = F.when(
        F.col("category_code").isNull() | (F.trim(F.col("category_code")) == ""),
        F.lit("unknown.other"),
    ).otherwise(F.col("category_code"))

    parts = F.split(cat_clean, "\\.")
    brand_clean = F.when(
        F.col("brand").isNull() | (F.trim(F.col("brand")) == ""),
        F.lit("unbranded"),
    ).otherwise(F.lower(F.trim(F.col("brand"))))

    # Mark exact replay duplicates without silently discarding them before contract inspection
    dup_window = Window.partitionBy(
        "user_id", "user_session", "product_id", "event_type", "event_time"
    ).orderBy("event_time")

    return (
        raw_df.withColumn("event_date", F.to_date("event_time"))
        .withColumn("event_hour", F.hour("event_time"))
        .withColumn("category_code_clean", cat_clean)
        .withColumn("category_l1", parts.getItem(0))
        .withColumn(
            "category_l2",
            F.when(F.size(parts) > 1, parts.getItem(1)).otherwise(F.lit("general")),
        )
        .withColumn("brand_clean", brand_clean)
        .withColumn(
            "price_tier",
            F.when(F.col("price") < 50.0, F.lit("low"))
            .when(F.col("price") < 200.0, F.lit("mid"))
            .when(F.col("price") < 600.0, F.lit("high"))
            .otherwise(F.lit("luxury")),
        )
        .withColumn("is_missing_category", F.col("category_code").isNull() | (F.trim(F.col("category_code")) == ""))
        .withColumn("event_seq_dup", F.row_number().over(dup_window))
        .withColumn("is_duplicate_event", F.col("event_seq_dup") > 1)
        .drop("event_seq_dup")
    )


def ingest_raw_to_parquet(
    spark: SparkSession,
    raw_dir: Path = RAW_DIR,
    parquet_dir: Path = PARQUET_DIR,
    run_contracts: bool = True,
) -> dict[str, object]:
    """Read raw REES46 CSV files with explicit schema and write Hive-partitioned Parquet."""
    csv_files = [
        str(p) for p in sorted(raw_dir.glob("*.csv")) if p.name != "product_catalog.csv"
    ]
    if not csv_files:
        raise FileNotFoundError(f"No clickstream CSV files found in {raw_dir}")
    raw_df = (
        spark.read.option("header", "true")
        .option("timestampFormat", "yyyy-MM-dd HH:mm:ss 'UTC'")
        .schema(REES46_SCHEMA)
        .csv(csv_files)
    )

    enriched_df = enrich_clickstream_df(raw_df).cache()
    total_rows = enriched_df.count()

    contract_summary = None
    if run_contracts:
        result = evaluate_data_contracts(enriched_df)
        hourly_health = evaluate_hourly_telemetry_health(enriched_df)
        persist_contract_report(result, hourly_health)
        contract_summary = {
            "passed": result.passed,
            "violations": result.violations,
            "duplicate_event_rate": result.duplicate_event_rate,
            "null_rate_category_code": result.null_rate_category_code,
        }

    parquet_dir.mkdir(parents=True, exist_ok=True)
    (
        enriched_df.repartition("event_date", "event_type")
        .write.mode("overwrite")
        .partitionBy("event_date", "event_type")
        .parquet(str(parquet_dir))
    )
    enriched_df.unpersist()

    return {
        "total_rows_ingested": total_rows,
        "parquet_dir": str(parquet_dir),
        "contracts": contract_summary,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest raw REES46 CSVs to partitioned Parquet.")
    parser.add_argument("--raw-dir", type=Path, default=RAW_DIR)
    parser.add_argument("--parquet-dir", type=Path, default=PARQUET_DIR)
    parser.add_argument("--skip-contracts", action="store_true")
    args = parser.parse_args()

    spark = get_spark_session("ingest-partitioned-parquet")
    try:
        summary = ingest_raw_to_parquet(
            spark,
            raw_dir=args.raw_dir,
            parquet_dir=args.parquet_dir,
            run_contracts=not args.skip_contracts,
        )
        print(summary)
    finally:
        spark.stop()


if __name__ == "__main__":
    main()
