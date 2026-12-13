"""PySpark ETL: flatten evolved nested JSON logs, deduplicate retries, and write curated Parquet + 3NF tables."""

from __future__ import annotations

import argparse
from pathlib import Path

import duckdb
from pyspark.sql import DataFrame, SparkSession, Window
from pyspark.sql import functions as F

from ingestion.lakehouse_storage import LAKE_DIR
from spark_jobs.config import CATALOG_PATH, DB_PATH
from spark_jobs.spark_session import get_spark_session


def flatten_and_deduplicate_orders(raw_json_df: DataFrame) -> DataFrame:
    """Flatten nested payment/device/shipping structs and deduplicate late-arriving order_id retries."""
    cols = set(raw_json_df.columns)

    df = raw_json_df.withColumn("event_ts_parsed", F.to_timestamp("event_ts")).withColumn(
        "dt", F.to_date("event_ts_parsed")
    )
    df = (
        df.withColumn("payment_gateway", F.col("payment.gateway"))
        .withColumn("payment_status", F.col("payment.status"))
        .withColumn("amount_usd", F.col("payment.amount_cents") / F.lit(100.0))
        .withColumn("payment_latency_ms", F.col("payment.latency_ms"))
        .withColumn("device_os", F.col("device.os"))
        .withColumn("app_version", F.col("device.app_version"))
    )

    # Schema evolution handling: v1 payloads do not carry shipping or experiments
    if "shipping" in cols:
        df = df.withColumn("shipping_tier", F.coalesce(F.col("shipping.tier"), F.lit("standard")))
        df = df.withColumn(
            "fulfillment_warehouse", F.coalesce(F.col("shipping.warehouse"), F.lit("us-east-1"))
        )
    else:
        df = df.withColumn("shipping_tier", F.lit("standard")).withColumn(
            "fulfillment_warehouse", F.lit("us-east-1")
        )

    if "experiments" in cols:
        df = df.withColumn(
            "experiment_variant",
            F.coalesce(F.element_at(F.col("experiments"), 1), F.lit("legacy_v1")),
        )
    else:
        df = df.withColumn("experiment_variant", F.lit("legacy_v1"))

    # Deduplicate late-arriving retries by keeping latest event_ts per order_id
    dedup_w = Window.partitionBy("order_id").orderBy(F.col("event_ts_parsed").desc())
    return (
        df.withColumn("_rn", F.row_number().over(dedup_w))
        .filter(F.col("_rn") == 1)
        .drop("_rn", "payment", "device", "shipping", "experiments")
    )


def run_lakehouse_etl(
    spark: SparkSession,
    lake_dir: Path = LAKE_DIR,
    catalog_path: Path = CATALOG_PATH,
    db_path: Path = DB_PATH,
) -> dict[str, int]:
    """Read raw nested JSON logs from medallion raw/, flatten, write curated Parquet & 3NF operational tables."""
    raw_orders_dir = lake_dir / "raw" / "order_logs"
    raw_files = [str(p) for p in sorted(raw_orders_dir.rglob("*.jsonl"))]
    if not raw_files:
        raise FileNotFoundError(f"No raw JSONL files found under {raw_orders_dir}")

    raw_df = spark.read.option("mergeSchema", "true").json(raw_files)
    raw_count = raw_df.count()
    curated_df = flatten_and_deduplicate_orders(raw_df).cache()
    curated_count = curated_df.count()

    # Write staged + Hive-partitioned curated Parquet
    staged_path = lake_dir / "staged" / "orders_flat"
    curated_path = lake_dir / "curated" / "orders_enriched"
    curated_df.write.mode("overwrite").partitionBy("dt").parquet(str(staged_path))
    curated_df.write.mode("overwrite").partitionBy("dt", "payment_status").parquet(str(curated_path))

    orders_pd = curated_df.select(
        "order_id",
        "user_id",
        "user_session",
        "dt",
        "event_ts_parsed",
        "schema_version",
        "category_l1",
        "price_tier",
        "payment_gateway",
        "payment_status",
        "amount_usd",
        "payment_latency_ms",
        "device_os",
        "shipping_tier",
        "fulfillment_warehouse",
        "experiment_variant",
    ).toPandas()
    curated_df.unpersist()

    # Materialize curated orders & operational catalog in DuckDB for 3NF + Star Schema dbt models
    con = duckdb.connect(str(db_path))
    try:
        con.register("orders_pd_view", orders_pd)
        con.execute("CREATE OR REPLACE TABLE raw_orders_curated AS SELECT * FROM orders_pd_view")
        if catalog_path.exists():
            con.execute(
                f"CREATE OR REPLACE TABLE raw_product_catalog AS SELECT * FROM read_csv_auto('{catalog_path}')"
            )
    finally:
        con.close()

    return {
        "raw_json_records": int(raw_count),
        "deduplicated_orders": int(curated_count),
        "duplicates_removed": int(raw_count - curated_count),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Flatten nested JSON order logs to curated Parquet.")
    parser.add_argument("--lake-dir", type=Path, default=LAKE_DIR)
    args = parser.parse_args()

    spark = get_spark_session("flatten-lakehouse-etl")
    try:
        print(run_lakehouse_etl(spark, lake_dir=args.lake_dir))
    finally:
        spark.stop()


if __name__ == "__main__":
    main()
