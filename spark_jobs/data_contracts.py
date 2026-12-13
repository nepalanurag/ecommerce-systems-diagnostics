"""Automated data-contract checks on PySpark clickstream DataFrames."""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import duckdb
from pyspark.sql import DataFrame
from pyspark.sql import functions as F

from spark_jobs.config import (
    ARTIFACTS_DIR,
    CONTRACT_THRESHOLDS,
    DB_PATH,
    REES46_SCHEMA,
    VALID_EVENT_TYPES,
)


@dataclass
class ContractCheckResult:
    """Result of evaluating automated data contracts on a clickstream DataFrame."""

    run_timestamp: str
    total_rows: int
    schema_valid: bool
    missing_columns: list[str]
    null_rate_category_code: float
    null_rate_brand: float
    null_rate_user_session: float
    duplicate_event_rate: float
    invalid_price_rate: float
    invalid_event_type_rate: float
    passed: bool
    violations: list[str]


def evaluate_data_contracts(
    df: DataFrame,
    thresholds: dict[str, float] | None = None,
) -> ContractCheckResult:
    """Run automated schema, null-spike, duplicate-event, and price contract gates."""
    limits = thresholds or CONTRACT_THRESHOLDS
    expected_cols = [field.name for field in REES46_SCHEMA.fields]
    missing_columns = [c for c in expected_cols if c not in df.columns]
    schema_valid = len(missing_columns) == 0

    total_rows = df.count()
    if total_rows == 0 or not schema_valid:
        violations = ["empty_dataset"] if total_rows == 0 else [f"missing_columns:{missing_columns}"]
        return ContractCheckResult(
            run_timestamp=datetime.now(UTC).isoformat(),
            total_rows=total_rows,
            schema_valid=schema_valid,
            missing_columns=missing_columns,
            null_rate_category_code=1.0,
            null_rate_brand=1.0,
            null_rate_user_session=1.0,
            duplicate_event_rate=0.0,
            invalid_price_rate=0.0,
            invalid_event_type_rate=0.0,
            passed=False,
            violations=violations,
        )

    agg_row = df.agg(
        F.avg(F.when(F.col("category_code").isNull() | (F.trim("category_code") == ""), 1.0).otherwise(0.0)).alias(
            "null_cat"
        ),
        F.avg(F.when(F.col("brand").isNull() | (F.trim("brand") == ""), 1.0).otherwise(0.0)).alias("null_brand"),
        F.avg(F.when(F.col("user_session").isNull() | (F.trim("user_session") == ""), 1.0).otherwise(0.0)).alias(
            "null_session"
        ),
        F.avg(F.when((F.col("price") <= 0.0) | (F.col("price") > 50000.0) | F.col("price").isNull(), 1.0).otherwise(0.0)).alias(
            "invalid_price"
        ),
        F.avg(F.when(~F.col("event_type").isin(list(VALID_EVENT_TYPES)), 1.0).otherwise(0.0)).alias("invalid_event"),
    ).collect()[0]

    distinct_events = (
        df.select("user_id", "user_session", "product_id", "event_type", "event_time")
        .dropDuplicates()
        .count()
    )
    duplicate_rate = max(0.0, (total_rows - distinct_events) / float(total_rows))

    null_cat = float(agg_row["null_cat"] or 0.0)
    null_brand = float(agg_row["null_brand"] or 0.0)
    null_session = float(agg_row["null_session"] or 0.0)
    invalid_price = float(agg_row["invalid_price"] or 0.0)
    invalid_event = float(agg_row["invalid_event"] or 0.0)

    violations: list[str] = []
    if null_cat > limits["max_null_rate_category_code"]:
        violations.append(f"category_code_null_spike:{null_cat:.4f}")
    if null_brand > limits["max_null_rate_brand"]:
        violations.append(f"brand_null_spike:{null_brand:.4f}")
    if null_session > limits["max_null_rate_user_session"]:
        violations.append(f"user_session_null_spike:{null_session:.4f}")
    if duplicate_rate > limits["max_duplicate_event_rate"]:
        violations.append(f"duplicate_event_spike:{duplicate_rate:.4f}")
    if invalid_price > limits["max_invalid_price_rate"]:
        violations.append(f"invalid_price_spike:{invalid_price:.4f}")
    if invalid_event > 0.0:
        violations.append(f"invalid_event_type:{invalid_event:.4f}")

    return ContractCheckResult(
        run_timestamp=datetime.now(UTC).isoformat(),
        total_rows=total_rows,
        schema_valid=schema_valid,
        missing_columns=missing_columns,
        null_rate_category_code=round(null_cat, 6),
        null_rate_brand=round(null_brand, 6),
        null_rate_user_session=round(null_session, 6),
        duplicate_event_rate=round(duplicate_rate, 6),
        invalid_price_rate=round(invalid_price, 6),
        invalid_event_type_rate=round(invalid_event, 6),
        passed=len(violations) == 0,
        violations=violations,
    )


def evaluate_hourly_telemetry_health(df: DataFrame) -> list[dict[str, Any]]:
    """Compute hourly telemetry contract metrics so pipeline bugs are isolated by hour and slice."""
    hourly = (
        df.withColumn("event_date", F.to_date("event_time"))
        .withColumn("event_hour", F.hour("event_time"))
        .withColumn(
            "event_key",
            F.concat_ws("|", "user_id", "user_session", "product_id", "event_type", F.col("event_time").cast("string")),
        )
        .groupBy("event_date", "event_hour")
        .agg(
            F.count("*").alias("total_events"),
            F.countDistinct("event_key").alias("distinct_events"),
            F.avg(F.when(F.col("category_code").isNull() | (F.trim("category_code") == ""), 1.0).otherwise(0.0)).alias(
                "null_category_rate"
            ),
            F.avg(F.when((F.col("price") <= 0.0) | F.col("price").isNull(), 1.0).otherwise(0.0)).alias(
                "invalid_price_rate"
            ),
        )
        .withColumn(
            "duplicate_event_rate",
            F.when(F.col("total_events") > 0, (F.col("total_events") - F.col("distinct_events")) / F.col("total_events")).otherwise(0.0),
        )
        .orderBy("event_date", "event_hour")
    )

    records = []
    for row in hourly.collect():
        dup_rate = float(row["duplicate_event_rate"])
        null_cat = float(row["null_category_rate"])
        bad_price = float(row["invalid_price_rate"])
        flags = []
        if dup_rate > CONTRACT_THRESHOLDS["max_duplicate_event_rate"]:
            flags.append("duplicate_event_spike")
        if null_cat > CONTRACT_THRESHOLDS["max_null_rate_category_code"]:
            flags.append("category_code_null_spike")
        if bad_price > CONTRACT_THRESHOLDS["max_invalid_price_rate"]:
            flags.append("invalid_price_spike")
        records.append(
            {
                "event_date": str(row["event_date"]),
                "event_hour": int(row["event_hour"]),
                "total_events": int(row["total_events"]),
                "duplicate_event_rate": round(dup_rate, 6),
                "null_category_rate": round(null_cat, 6),
                "invalid_price_rate": round(bad_price, 6),
                "contract_passed": len(flags) == 0,
                "flags": flags,
            }
        )
    return records


def persist_contract_report(
    result: ContractCheckResult,
    hourly_health: list[dict[str, Any]],
    db_path: Path = DB_PATH,
    artifacts_dir: Path = ARTIFACTS_DIR,
) -> Path:
    """Save overall contract check and hourly telemetry health into DuckDB and JSON."""
    artifacts_dir.mkdir(parents=True, exist_ok=True)
    db_path.parent.mkdir(parents=True, exist_ok=True)

    payload = {
        "summary": asdict(result),
        "hourly_health": hourly_health,
    }
    json_path = artifacts_dir / "latest_data_contracts.json"
    json_path.write_text(json.dumps(payload, indent=2))

    con = duckdb.connect(str(db_path))
    try:
        con.execute(
            """
            CREATE TABLE IF NOT EXISTS data_contract_runs (
                run_timestamp VARCHAR,
                total_rows BIGINT,
                schema_valid BOOLEAN,
                null_rate_category_code DOUBLE,
                null_rate_brand DOUBLE,
                null_rate_user_session DOUBLE,
                duplicate_event_rate DOUBLE,
                invalid_price_rate DOUBLE,
                passed BOOLEAN,
                violations_json VARCHAR
            )
            """
        )
        con.execute(
            """
            INSERT INTO data_contract_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            [
                result.run_timestamp,
                result.total_rows,
                result.schema_valid,
                result.null_rate_category_code,
                result.null_rate_brand,
                result.null_rate_user_session,
                result.duplicate_event_rate,
                result.invalid_price_rate,
                result.passed,
                json.dumps(result.violations),
            ],
        )

        con.execute(
            """
            CREATE OR REPLACE TABLE telemetry_health_hourly (
                event_date DATE,
                event_hour INTEGER,
                total_events BIGINT,
                duplicate_event_rate DOUBLE,
                null_category_rate DOUBLE,
                invalid_price_rate DOUBLE,
                contract_passed BOOLEAN,
                flags_json VARCHAR
            )
            """
        )
        if hourly_health:
            con.executemany(
                """
                INSERT INTO telemetry_health_hourly VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        r["event_date"],
                        r["event_hour"],
                        r["total_events"],
                        r["duplicate_event_rate"],
                        r["null_category_rate"],
                        r["invalid_price_rate"],
                        r["contract_passed"],
                        json.dumps(r["flags"]),
                    )
                    for r in hourly_health
                ],
            )
    finally:
        con.close()

    return json_path
