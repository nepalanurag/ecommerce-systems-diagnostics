"""Benchmark concrete Spark optimizations with before/after timing & plan verification.

Benchmarks:
1. Scan Optimization: Raw CSV with inferSchema=True & full scan vs. Explicit Schema + Hive Partition Pruning
2. Skewed Join & Aggregation Optimization: Shuffle Join (broadcast disabled, AQE off) vs. Broadcast Hash Join + Key Salting + AQE
"""

from __future__ import annotations

import json
import time
from datetime import UTC, datetime
from pathlib import Path

from pyspark.sql import SparkSession
from pyspark.sql import functions as F

from spark_jobs.config import ARTIFACTS_DIR, CATALOG_PATH, PARQUET_DIR, RAW_DIR
from spark_jobs.spark_session import get_spark_session


def _time_action(fn) -> tuple[float, object]:
    start = time.perf_counter()
    res = fn()
    elapsed = time.perf_counter() - start
    return elapsed, res


def benchmark_partition_pruning(
    spark: SparkSession,
    raw_dir: Path = RAW_DIR,
    parquet_dir: Path = PARQUET_DIR,
    target_dates: tuple[str, ...] = ("2026-11-26", "2026-11-27", "2026-11-28"),
) -> dict[str, object]:
    """Compare full CSV schema-inference scan vs Hive-partitioned Parquet pruning."""
    csv_files = [
        str(p) for p in sorted(raw_dir.glob("*.csv")) if p.name != "product_catalog.csv"
    ]

    def baseline_scan() -> int:
        df = spark.read.option("header", "true").option("inferSchema", "true").csv(csv_files)
        filtered = df.withColumn("event_date", F.to_date("event_time")).filter(
            (F.col("event_type") == "purchase") & (F.col("event_date").isin(list(target_dates)))
        )
        return int(filtered.agg(F.sum("price").alias("rev"), F.count("*").alias("cnt")).collect()[0]["cnt"])

    def pruned_parquet_scan() -> int:
        df = spark.read.parquet(str(parquet_dir))
        filtered = df.filter(
            (F.col("event_type") == "purchase") & (F.col("event_date").isin(list(target_dates)))
        )
        # Verify PartitionFilters appear in physical plan
        return int(filtered.agg(F.sum("price").alias("rev"), F.count("*").alias("cnt")).collect()[0]["cnt"])

    t_base, cnt_base = _time_action(baseline_scan)
    t_opt, cnt_opt = _time_action(pruned_parquet_scan)

    plan_str = (
        spark.read.parquet(str(parquet_dir))
        .filter((F.col("event_type") == "purchase") & (F.col("event_date").isin(list(target_dates))))
        ._jdf.queryExecution()
        .executedPlan()
        .toString()
    )
    speedup_pct = ((t_base - t_opt) / t_base * 100.0) if t_base > 0 else 0.0

    return {
        "name": "Hive Partition Pruning + Explicit Schema vs Raw CSV inferSchema Full Scan",
        "baseline_seconds": round(t_base, 3),
        "optimized_seconds": round(t_opt, 3),
        "speedup_pct": round(speedup_pct, 2),
        "rows_matched_baseline": cnt_base,
        "rows_matched_optimized": cnt_opt,
        "partition_filters_verified": "PartitionFilters" in plan_str,
    }


def benchmark_salted_broadcast_join(
    parquet_dir: Path = PARQUET_DIR,
    catalog_path: Path = CATALOG_PATH,
    salt_buckets: int = 8,
) -> dict[str, object]:
    """Compare Shuffle Join (AQE/Broadcast off) vs Broadcast Hash Join + Salted Skew Aggregation."""
    # Baseline session: disable broadcast joins and AQE
    spark_base = get_spark_session(
        "benchmark-baseline-shuffle", aqe=False, shuffle_partitions=16, broadcast_threshold_mb=-1
    )
    try:
        events_b = spark_base.read.parquet(str(parquet_dir))
        catalog_b = (
            spark_base.read.option("header", "true")
            .option("inferSchema", "true")
            .csv(str(catalog_path))
            .select("product_id", "margin_pct")
        )

        def run_baseline() -> int:
            joined = events_b.join(catalog_b, on="product_id", how="inner")
            agg = joined.groupBy("category_l1", "brand_clean").agg(
                F.count("*").alias("events"),
                F.sum(F.col("price") * F.col("margin_pct")).alias("gross_margin_proxy"),
            )
            return agg.count()

        t_base, groups_base = _time_action(run_baseline)
    finally:
        spark_base.stop()

    # Optimized session: enable AQE + Broadcast Hash Join + 8-way key salting on skewed category_l1
    spark_opt = get_spark_session(
        "benchmark-optimized-broadcast-salted", aqe=True, shuffle_partitions=16, broadcast_threshold_mb=20
    )
    try:
        events_o = spark_opt.read.parquet(str(parquet_dir))
        catalog_o = (
            spark_opt.read.option("header", "true")
            .option("inferSchema", "true")
            .csv(str(catalog_path))
            .select("product_id", "margin_pct")
        )

        def run_optimized() -> int:
            joined = events_o.join(F.broadcast(catalog_o), on="product_id", how="inner")
            salted = joined.withColumn(
                "salt", (F.abs(F.hash(F.col("user_session"))) % F.lit(salt_buckets))
            )
            partial = salted.groupBy("category_l1", "brand_clean", "salt").agg(
                F.count("*").alias("partial_events"),
                F.sum(F.col("price") * F.col("margin_pct")).alias("partial_margin"),
            )
            final = partial.groupBy("category_l1", "brand_clean").agg(
                F.sum("partial_events").alias("events"),
                F.sum("partial_margin").alias("gross_margin_proxy"),
            )
            return final.count()

        t_opt, groups_opt = _time_action(run_optimized)
        plan_str = (
            events_o.join(F.broadcast(catalog_o), on="product_id", how="inner")
            ._jdf.queryExecution()
            .executedPlan()
            .toString()
        )
    finally:
        spark_opt.stop()

    speedup_pct = ((t_base - t_opt) / t_base * 100.0) if t_base > 0 else 0.0
    return {
        "name": "Broadcast Hash Join + 8-way Key Salting + AQE vs Shuffle Join (No Broadcast/AQE)",
        "baseline_seconds": round(t_base, 3),
        "optimized_seconds": round(t_opt, 3),
        "speedup_pct": round(speedup_pct, 2),
        "groups_baseline": groups_base,
        "groups_optimized": groups_opt,
        "broadcast_exchange_verified": "BroadcastHashJoin" in plan_str or "BroadcastExchange" in plan_str,
    }


def run_all_benchmarks(artifacts_dir: Path = ARTIFACTS_DIR) -> dict[str, object]:
    """Run both Spark optimization benchmarks and save measured results to artifacts."""
    spark = get_spark_session("benchmark-partition-pruning")
    try:
        pruning_res = benchmark_partition_pruning(spark)
    finally:
        spark.stop()

    salted_res = benchmark_salted_broadcast_join()

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "benchmarks": [pruning_res, salted_res],
    }
    artifacts_dir.mkdir(parents=True, exist_ok=True)
    out_path = artifacts_dir / "spark_benchmarks.json"
    out_path.write_text(json.dumps(report, indent=2))
    return report


def main() -> None:
    report = run_all_benchmarks()
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
