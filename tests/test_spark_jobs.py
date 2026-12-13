"""Unit and integration tests for PySpark ingestion, data contracts, and sessionization."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest
from pyspark.sql import Row

from spark_jobs.config import REES46_SCHEMA
from spark_jobs.data_contracts import evaluate_data_contracts
from spark_jobs.ingest_partition import enrich_clickstream_df
from spark_jobs.sessionize_funnel import aggregate_hourly_slice_kpis, build_session_funnel_df
from spark_jobs.spark_session import get_spark_session


@pytest.fixture(scope="module")
def spark():
    session = get_spark_session("pytest-spark-jobs", master="local[2]", shuffle_partitions=4)
    yield session
    session.stop()


def test_enrich_and_contracts_pass_clean_data(spark):
    rows = [
        Row(
            event_time=datetime(2026, 11, 1, 10, 0, 0, tzinfo=UTC),
            event_type="view",
            product_id=101,
            category_id=1,
            category_code="electronics.smartphone",
            brand="apple",
            price=799.0,
            user_id=501,
            user_session="s1",
        ),
        Row(
            event_time=datetime(2026, 11, 1, 10, 2, 0, tzinfo=UTC),
            event_type="cart",
            product_id=101,
            category_id=1,
            category_code="electronics.smartphone",
            brand="apple",
            price=799.0,
            user_id=501,
            user_session="s1",
        ),
        Row(
            event_time=datetime(2026, 11, 1, 10, 5, 0, tzinfo=UTC),
            event_type="purchase",
            product_id=101,
            category_id=1,
            category_code="electronics.smartphone",
            brand="apple",
            price=799.0,
            user_id=501,
            user_session="s1",
        ),
    ]
    df = spark.createDataFrame(rows, schema=REES46_SCHEMA)
    enriched = enrich_clickstream_df(df)
    res = evaluate_data_contracts(enriched)

    assert res.passed is True
    assert res.total_rows == 3
    assert res.duplicate_event_rate == 0.0
    assert enriched.filter("category_l1 = 'electronics' AND price_tier = 'luxury'").count() == 3


def test_contracts_catch_duplicate_and_null_spikes(spark):
    base_row = Row(
        event_time=datetime(2026, 11, 1, 10, 0, 0, tzinfo=UTC),
        event_type="view",
        product_id=102,
        category_id=1,
        category_code="",
        brand="nike",
        price=-10.0,
        user_id=502,
        user_session="s2",
    )
    df = spark.createDataFrame([base_row, base_row, base_row], schema=REES46_SCHEMA)
    res = evaluate_data_contracts(df)

    assert res.passed is False
    assert any("duplicate_event_spike" in v for v in res.violations)
    assert any("category_code_null_spike" in v for v in res.violations)
    assert any("invalid_price_spike" in v for v in res.violations)


def test_sessionization_preserves_session_despite_missing_view_category(spark, tmp_path: Path):
    rows = [
        Row(
            event_time=datetime(2026, 11, 1, 12, 0, 0, tzinfo=UTC),
            event_type="view",
            product_id=201,
            category_id=2,
            category_code="",  # Missing category on view only
            brand="sony",
            price=120.0,
            user_id=601,
            user_session="s-mixed",
        ),
        Row(
            event_time=datetime(2026, 11, 1, 12, 1, 0, tzinfo=UTC),
            event_type="cart",
            product_id=201,
            category_id=2,
            category_code="electronics.audio.headphone",
            brand="sony",
            price=120.0,
            user_id=601,
            user_session="s-mixed",
        ),
        Row(
            event_time=datetime(2026, 11, 1, 12, 4, 0, tzinfo=UTC),
            event_type="purchase",
            product_id=201,
            category_id=2,
            category_code="electronics.audio.headphone",
            brand="sony",
            price=120.0,
            user_id=601,
            user_session="s-mixed",
        ),
    ]
    df = spark.createDataFrame(rows, schema=REES46_SCHEMA)
    enriched = enrich_clickstream_df(df)

    # Verify Hive-partitioned write & partition pruning plan
    pq_dir = tmp_path / "events"
    enriched.write.mode("overwrite").partitionBy("event_date", "event_type").parquet(str(pq_dir))
    pruned = spark.read.parquet(str(pq_dir)).filter("event_type = 'purchase'")
    assert "PartitionFilters" in pruned._jdf.queryExecution().executedPlan().toString()

    sessions = build_session_funnel_df(enriched)
    assert sessions.count() == 1
    hourly = aggregate_hourly_slice_kpis(sessions).collect()[0]
    assert hourly["category_l1"] == "electronics"
    assert hourly["sessions"] == 1
    assert hourly["purchase_sessions"] == 1
    assert float(hourly["total_revenue"]) == pytest.approx(120.0)
