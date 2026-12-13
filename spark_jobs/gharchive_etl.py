"""Real GH Archive multi-million-row nested JSON ingestion, Spark corrupt-record DLQ, and cluster benchmarks."""

from __future__ import annotations

import argparse
import json
import time
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

from pyspark.sql import DataFrame, SparkSession
from pyspark.sql import functions as F
from pyspark.sql.types import (
    BooleanType,
    LongType,
    StringType,
    StructField,
    StructType,
)

from ingestion.lakehouse_storage import LAKE_DIR
from spark_jobs.config import ARTIFACTS_DIR, DATA_DIR
from spark_jobs.spark_session import get_spark_session

GHARCHIVE_RAW_DIR = DATA_DIR / "gharchive_raw"

GHARCHIVE_SCHEMA = StructType(
    [
        StructField("id", StringType(), True),
        StructField("type", StringType(), True),
        StructField("public", BooleanType(), True),
        StructField("created_at", StringType(), True),
        StructField(
            "actor",
            StructType(
                [
                    StructField("id", LongType(), True),
                    StructField("login", StringType(), True),
                ]
            ),
            True,
        ),
        StructField(
            "repo",
            StructType(
                [
                    StructField("id", LongType(), True),
                    StructField("name", StringType(), True),
                ]
            ),
            True,
        ),
        StructField(
            "org",
            StructType(
                [
                    StructField("id", LongType(), True),
                    StructField("login", StringType(), True),
                ]
            ),
            True,
        ),
        StructField(
            "payload",
            StructType(
                [
                    StructField("action", StringType(), True),
                    StructField("push_id", LongType(), True),
                    StructField("size", LongType(), True),
                    StructField("ref_type", StringType(), True),
                ]
            ),
            True,
        ),
    ]
)


def download_gharchive_hours(
    date_str: str = "2024-11-15",
    start_hour: int = 12,
    end_hour: int = 21,
    output_dir: Path = GHARCHIVE_RAW_DIR,
) -> list[Path]:
    """Download public hourly GH Archive .json.gz files idempotently."""
    output_dir.mkdir(parents=True, exist_ok=True)
    paths: list[Path] = []
    for hr in range(start_hour, end_hour + 1):
        fname = f"{date_str}-{hr}.json.gz"
        dest = output_dir / fname
        if not dest.exists() or dest.stat().st_size < 1024:
            url = f"https://data.gharchive.org/{fname}"
            urllib.request.urlretrieve(url, dest)
        paths.append(dest)
    return paths


def stage_corrupt_probe(output_dir: Path = GHARCHIVE_RAW_DIR) -> Path:
    """Create a small malformed-JSON shard to verify PySpark columnNameOfCorruptRecord DLQ."""
    output_dir.mkdir(parents=True, exist_ok=True)
    probe = output_dir / "corrupt_probe.json"
    probe.write_text(
        '{"id": "corrupt-1", "type": "PushEvent", "actor": {broken_json\n'
        '{"id": "corrupt-2", "created_at": "bad", "payload": [\n',
        encoding="utf-8",
    )
    return probe


def flatten_gharchive_events(raw_text_df: DataFrame) -> tuple[DataFrame, DataFrame]:
    """Parse raw JSON lines with from_json and split valid events from corrupt DLQ rows."""
    parsed_df = raw_text_df.withColumn("parsed", F.from_json(F.col("value"), GHARCHIVE_SCHEMA))

    corrupt_df = parsed_df.filter(F.col("parsed").isNull() | F.col("parsed.id").isNull()).select(
        F.col("value").alias("raw_payload"),
        F.lit("PYSPARK_JSON_PARSE_ERROR").alias("error_code"),
    )

    valid_df = (
        parsed_df.filter(F.col("parsed").isNotNull() & F.col("parsed.id").isNotNull())
        .select("parsed.*")
        .withColumn("event_ts", F.to_timestamp("created_at"))
        .withColumn("dt", F.to_date("event_ts"))
        .withColumn("event_hour", F.hour("event_ts"))
        .select(
            F.col("id").alias("event_id"),
            F.col("type").alias("event_type"),
            F.col("dt"),
            F.col("event_hour"),
            F.col("event_ts"),
            F.col("actor.id").alias("actor_id"),
            F.coalesce(F.col("actor.login"), F.lit("unknown")).alias("actor_login"),
            F.col("actor.login").endswith("[bot]").alias("is_bot"),
            F.col("repo.id").alias("repo_id"),
            F.coalesce(F.col("repo.name"), F.lit("unknown/repo")).alias("repo_name"),
            F.split(F.coalesce(F.col("repo.name"), F.lit("unknown/repo")), "/").getItem(0).alias("repo_owner"),
            F.col("org.login").alias("org_login"),
            F.col("payload.action").alias("payload_action"),
            F.coalesce(F.col("payload.size"), F.lit(0)).alias("push_commit_count"),
        )
    )
    return valid_df, corrupt_df


def run_gharchive_etl_and_benchmarks(
    spark: SparkSession,
    raw_dir: Path = GHARCHIVE_RAW_DIR,
    lake_dir: Path = LAKE_DIR,
    artifacts_dir: Path = ARTIFACTS_DIR,
) -> dict[str, object]:
    """Ingest real GH Archive nested JSON streams, route corrupt rows to DLQ, write Parquet, and benchmark."""
    input_files = sorted(
        [str(p) for p in raw_dir.glob("*.json.gz")] + [str(p) for p in raw_dir.glob("*.json")]
    )
    if not input_files:
        raise FileNotFoundError(f"No GH Archive JSON files found in {raw_dir}")

    t_ingest_start = time.perf_counter()
    raw_text_df = spark.read.text(input_files)
    valid_df, corrupt_df = flatten_gharchive_events(raw_text_df)

    dlq_path = lake_dir / "quarantine" / "gharchive_dlq"
    curated_path = lake_dir / "curated" / "gharchive_events"

    corrupt_df.write.mode("overwrite").parquet(str(dlq_path))
    corrupt_count = spark.read.parquet(str(dlq_path)).count()

    # Write Hive-partitioned Parquet by dt and event_type
    valid_df.repartition(16, "dt", "event_type").write.mode("overwrite").partitionBy(
        "dt", "event_type"
    ).parquet(str(curated_path))
    ingest_sec = time.perf_counter() - t_ingest_start

    curated = spark.read.parquet(str(curated_path))
    total_valid = curated.count()
    bot_share_row = curated.agg(
        F.avg(F.when(F.col("is_bot"), 1.0).otherwise(0.0)).alias("bot_rate"),
        F.countDistinct("actor_id").alias("distinct_actors"),
        F.countDistinct("repo_id").alias("distinct_repos"),
    ).collect()[0]

    # Benchmark 1: Raw Gzipped JSON Full Scan vs Hive-Partitioned Parquet Columnar Pruning
    t0 = time.perf_counter()
    raw_push = (
        spark.read.schema(GHARCHIVE_SCHEMA)
        .json([str(p) for p in sorted(raw_dir.glob("*.json.gz"))])
        .filter(F.col("type") == "PushEvent")
        .agg(F.count("*").alias("cnt"), F.sum("payload.size").alias("commits"))
        .collect()[0]
    )
    t_raw_json = time.perf_counter() - t0

    t1 = time.perf_counter()
    pq_push = (
        spark.read.parquet(str(curated_path))
        .filter(F.col("event_type") == "PushEvent")
        .agg(F.count("*").alias("cnt"), F.sum("push_commit_count").alias("commits"))
        .collect()[0]
    )
    t_pruned_pq = time.perf_counter() - t1

    # Benchmark 2: Bot-Skewed Aggregation (AQE off) vs 8-way Salted Aggregation + AQE
    spark.conf.set("spark.sql.adaptive.enabled", "false")
    t2 = time.perf_counter()
    unskew_cnt = curated.groupBy("event_type", "is_bot", "actor_login").agg(F.count("*")).count()
    t_unskew = time.perf_counter() - t2

    spark.conf.set("spark.sql.adaptive.enabled", "true")
    t3 = time.perf_counter()
    salted_cnt = (
        curated.withColumn("salt", F.abs(F.hash(F.col("event_id"))) % F.lit(8))
        .groupBy("event_type", "is_bot", "actor_login", "salt")
        .agg(F.count("*").alias("partial_cnt"))
        .groupBy("event_type", "is_bot", "actor_login")
        .agg(F.sum("partial_cnt").alias("cnt"))
        .count()
    )
    t_salted = time.perf_counter() - t3

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "spark_master": spark.sparkContext.master,
        "dataset": "GH Archive Public Nested JSON Streams (2024-11-15)",
        "files_ingested": len([p for p in raw_dir.glob("*.json.gz")]),
        "total_valid_events": int(total_valid),
        "corrupt_records_quarantined": int(corrupt_count),
        "distinct_actors": int(bot_share_row["distinct_actors"]),
        "distinct_repos": int(bot_share_row["distinct_repos"]),
        "bot_traffic_share": round(float(bot_share_row["bot_rate"] or 0.0), 4),
        "etl_runtime_seconds": round(ingest_sec, 2),
        "benchmarks": [
            {
                "name": "Gzipped Nested JSON Full Scan vs Hive-Partitioned Parquet Pruning (PushEvent)",
                "baseline_seconds": round(t_raw_json, 3),
                "optimized_seconds": round(t_pruned_pq, 3),
                "speedup_pct": round((t_raw_json - t_pruned_pq) / max(t_raw_json, 1e-6) * 100.0, 2),
                "matched_push_events": int(pq_push["cnt"]),
                "matched_baseline": int(raw_push["cnt"]),
            },
            {
                "name": "Bot-Skewed GroupBy (AQE off) vs 8-Way Salted Partial Aggregation + AQE",
                "baseline_seconds": round(t_unskew, 3),
                "optimized_seconds": round(t_salted, 3),
                "speedup_pct": round((t_unskew - t_salted) / max(t_unskew, 1e-6) * 100.0, 2),
                "groups_baseline": int(unskew_cnt),
                "groups_optimized": int(salted_cnt),
            },
        ],
    }

    artifacts_dir.mkdir(parents=True, exist_ok=True)
    (artifacts_dir / "gharchive_spark_report.json").write_text(json.dumps(report, indent=2))
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest real GH Archive JSON streams in PySpark.")
    parser.add_argument("--date", default="2024-11-15")
    parser.add_argument("--start-hour", type=int, default=12)
    parser.add_argument("--end-hour", type=int, default=21)
    parser.add_argument("--master", default=None)
    parser.add_argument("--skip-download", action="store_true")
    args = parser.parse_args()

    if not args.skip_download:
        download_gharchive_hours(args.date, args.start_hour, args.end_hour)
    stage_corrupt_probe()

    spark = get_spark_session("gharchive-real-json-etl", master=args.master)
    try:
        report = run_gharchive_etl_and_benchmarks(spark)
        print(json.dumps(report, indent=2))
    finally:
        spark.stop()


if __name__ == "__main__":
    main()
