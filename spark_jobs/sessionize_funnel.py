"""Spark SQL sessionization, funnel step construction, and KPI rollups."""

from __future__ import annotations

import argparse
from pathlib import Path

import duckdb
from pyspark.sql import DataFrame, SparkSession
from pyspark.sql import functions as F

from spark_jobs.config import DB_PATH, PARQUET_DIR, ROLLUPS_DIR
from spark_jobs.spark_session import get_spark_session


def build_session_funnel_df(events_df: DataFrame) -> DataFrame:
    """Reconstruct session-level funnel steps and revenue via Spark SQL aggregations."""
    # Group by (user_session, event_date) so one missing-category view does not split a session.
    return (
        events_df.groupBy("user_session", "event_date")
        .agg(
            F.coalesce(
                F.max(F.when(F.col("category_l1") != "unknown", F.col("category_l1"))),
                F.lit("unknown"),
            ).alias("category_l1"),
            F.coalesce(
                F.max(F.when(F.col("brand_clean") != "unbranded", F.col("brand_clean"))),
                F.lit("unbranded"),
            ).alias("brand_clean"),
            F.first("price_tier").alias("price_tier"),
            F.min("event_hour").alias("session_hour"),
            F.sum(F.when(F.col("event_type") == "view", 1).otherwise(0)).alias("view_events"),
            F.sum(F.when(F.col("event_type") == "cart", 1).otherwise(0)).alias("cart_events"),
            F.sum(F.when(F.col("event_type") == "purchase", 1).otherwise(0)).alias("purchase_events"),
            F.max(F.when(F.col("event_type") == "view", 1).otherwise(0)).alias("has_view"),
            F.max(F.when(F.col("event_type") == "cart", 1).otherwise(0)).alias("has_cart"),
            F.max(F.when(F.col("event_type") == "purchase", 1).otherwise(0)).alias("has_purchase"),
            F.sum(F.when(F.col("event_type") == "purchase", F.col("price")).otherwise(0.0)).alias(
                "session_revenue"
            ),
            F.avg("price").alias("avg_session_price"),
            F.avg(F.when(F.col("is_duplicate_event"), 1.0).otherwise(0.0)).alias("dup_event_share"),
            F.avg(F.when(F.col("is_missing_category"), 1.0).otherwise(0.0)).alias("missing_cat_share"),
            (
                F.unix_timestamp(F.max("event_time")) - F.unix_timestamp(F.min("event_time"))
            ).alias("session_duration_sec"),
        )
    )


def aggregate_hourly_slice_kpis(sessions_df: DataFrame) -> DataFrame:
    """Aggregate hourly funnel KPIs by (event_date, session_hour, category_l1, price_tier)."""
    return (
        sessions_df.groupBy(
            "event_date",
            F.col("session_hour").alias("event_hour"),
            "category_l1",
            "price_tier",
        )
        .agg(
            F.count("*").alias("sessions"),
            F.sum("view_events").alias("views"),
            F.sum("cart_events").alias("carts"),
            F.sum("purchase_events").alias("purchases"),
            F.sum("has_cart").alias("cart_sessions"),
            F.sum("has_purchase").alias("purchase_sessions"),
            F.sum("session_revenue").alias("total_revenue"),
            F.avg("avg_session_price").alias("avg_price"),
            F.avg("dup_event_share").alias("duplicate_event_rate"),
            F.avg("missing_cat_share").alias("missing_category_rate"),
        )
        .withColumn(
            "view_to_cart_rate",
            F.when(F.col("sessions") > 0, F.col("cart_sessions") / F.col("sessions")).otherwise(0.0),
        )
        .withColumn(
            "cart_to_purchase_rate",
            F.when(F.col("cart_sessions") > 0, F.col("purchase_sessions") / F.col("cart_sessions")).otherwise(0.0),
        )
        .withColumn(
            "session_conversion_rate",
            F.when(F.col("sessions") > 0, F.col("purchase_sessions") / F.col("sessions")).otherwise(0.0),
        )
        .withColumn(
            "revenue_per_session",
            F.when(F.col("sessions") > 0, F.col("total_revenue") / F.col("sessions")).otherwise(0.0),
        )
        .withColumn(
            "views_per_session",
            F.when(F.col("sessions") > 0, F.col("views") / F.col("sessions")).otherwise(0.0),
        )
    )


def aggregate_daily_brand_kpis(sessions_df: DataFrame) -> DataFrame:
    """Aggregate daily KPIs across category_l1 x brand_clean x price_tier slices."""
    return (
        sessions_df.groupBy("event_date", "category_l1", "brand_clean", "price_tier")
        .agg(
            F.count("*").alias("sessions"),
            F.sum("view_events").alias("views"),
            F.sum("cart_events").alias("carts"),
            F.sum("purchase_events").alias("purchases"),
            F.sum("has_cart").alias("cart_sessions"),
            F.sum("has_purchase").alias("purchase_sessions"),
            F.sum("session_revenue").alias("total_revenue"),
            F.avg("avg_session_price").alias("avg_price"),
            F.avg("dup_event_share").alias("duplicate_event_rate"),
            F.avg("missing_cat_share").alias("missing_category_rate"),
        )
        .withColumn(
            "view_to_cart_rate",
            F.when(F.col("sessions") > 0, F.col("cart_sessions") / F.col("sessions")).otherwise(0.0),
        )
        .withColumn(
            "cart_to_purchase_rate",
            F.when(F.col("cart_sessions") > 0, F.col("purchase_sessions") / F.col("cart_sessions")).otherwise(0.0),
        )
        .withColumn(
            "session_conversion_rate",
            F.when(F.col("sessions") > 0, F.col("purchase_sessions") / F.col("sessions")).otherwise(0.0),
        )
        .withColumn(
            "revenue_per_session",
            F.when(F.col("sessions") > 0, F.col("total_revenue") / F.col("sessions")).otherwise(0.0),
        )
    )


def run_sessionization_rollups(
    spark: SparkSession,
    parquet_dir: Path = PARQUET_DIR,
    rollups_dir: Path = ROLLUPS_DIR,
    db_path: Path = DB_PATH,
) -> dict[str, int]:
    """Compute session funnel tables, write Parquet rollups, and sync into DuckDB."""
    events_df = spark.read.parquet(str(parquet_dir))
    sessions_df = build_session_funnel_df(events_df).cache()

    hourly_df = aggregate_hourly_slice_kpis(sessions_df)
    daily_brand_df = aggregate_daily_brand_kpis(sessions_df)

    rollups_dir.mkdir(parents=True, exist_ok=True)
    hourly_path = rollups_dir / "kpi_hourly_slice"
    daily_brand_path = rollups_dir / "kpi_daily_brand_slice"
    sessions_path = rollups_dir / "sessions"

    sessions_df.write.mode("overwrite").partitionBy("event_date").parquet(str(sessions_path))
    hourly_df.write.mode("overwrite").parquet(str(hourly_path))
    daily_brand_df.write.mode("overwrite").parquet(str(daily_brand_path))

    hourly_pd = hourly_df.toPandas()
    daily_brand_pd = daily_brand_df.toPandas()
    session_count = sessions_df.count()
    sessions_df.unpersist()

    db_path.parent.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(str(db_path))
    try:
        con.register("hourly_pd_view", hourly_pd)
        con.execute("CREATE OR REPLACE TABLE kpi_hourly_slice AS SELECT * FROM hourly_pd_view")
        con.register("daily_brand_pd_view", daily_brand_pd)
        con.execute("CREATE OR REPLACE TABLE kpi_daily_brand_slice AS SELECT * FROM daily_brand_pd_view")
    finally:
        con.close()

    return {
        "sessions": int(session_count),
        "hourly_slice_rows": len(hourly_pd),
        "daily_brand_slice_rows": len(daily_brand_pd),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Spark SQL session funnel & KPI rollups.")
    parser.add_argument("--parquet-dir", type=Path, default=PARQUET_DIR)
    parser.add_argument("--rollups-dir", type=Path, default=ROLLUPS_DIR)
    parser.add_argument("--db-path", type=Path, default=DB_PATH)
    args = parser.parse_args()

    spark = get_spark_session("sessionize-funnel-rollups")
    try:
        summary = run_sessionization_rollups(
            spark,
            parquet_dir=args.parquet_dir,
            rollups_dir=args.rollups_dir,
            db_path=args.db_path,
        )
        print(summary)
    finally:
        spark.stop()


if __name__ == "__main__":
    main()
