"""SparkSession factory supporting Docker Spark cluster and local execution."""

from __future__ import annotations

import os
import sys
from pathlib import Path

from pyspark.sql import SparkSession

MAC_OPENJDK_17 = Path("/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home")


def ensure_java_home() -> None:
    """Set JAVA_HOME and PySpark Python interpreter paths if not already configured."""
    if not os.environ.get("JAVA_HOME") and MAC_OPENJDK_17.exists():
        os.environ["JAVA_HOME"] = str(MAC_OPENJDK_17)
    os.environ.setdefault("PYSPARK_PYTHON", sys.executable)
    os.environ.setdefault("PYSPARK_DRIVER_PYTHON", sys.executable)


def get_spark_session(
    app_name: str = "ecommerce-systems-diagnostics",
    master: str | None = None,
    aqe: bool = True,
    shuffle_partitions: int = 16,
    broadcast_threshold_mb: int = 10,
) -> SparkSession:
    """Create or retrieve a configured SparkSession."""
    ensure_java_home()
    resolved_master = master or os.environ.get("SPARK_MASTER", "local[*]")

    builder = (
        SparkSession.builder.appName(app_name)
        .master(resolved_master)
        .config("spark.driver.memory", os.environ.get("SPARK_DRIVER_MEMORY", "2g"))
        .config("spark.sql.shuffle.partitions", str(shuffle_partitions))
        .config("spark.sql.adaptive.enabled", str(aqe).lower())
        .config("spark.sql.adaptive.coalescePartitions.enabled", str(aqe).lower())
        .config("spark.sql.adaptive.skewJoin.enabled", str(aqe).lower())
        .config("spark.sql.sources.partitionOverwriteMode", "dynamic")
        .config("spark.sql.parquet.compression.codec", "snappy")
        .config("spark.sql.session.timeZone", "UTC")
        .config(
            "spark.sql.autoBroadcastJoinThreshold",
            str(broadcast_threshold_mb * 1024 * 1024) if broadcast_threshold_mb >= 0 else "-1",
        )
        .config("spark.ui.showConsoleProgress", "false")
    )
    spark = builder.getOrCreate()
    spark.sparkContext.setLogLevel("WARN")
    return spark
