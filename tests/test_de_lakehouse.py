"""Tests for multi-source JSON/DLQ ingestion, NoSQL session store, and PySpark schema evolution ETL."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from ingestion.json_ingestor import ingest_json_feeds
from ingestion.lakehouse_storage import SessionStateNoSQLStore
from spark_jobs.flatten_lakehouse_etl import flatten_and_deduplicate_orders
from spark_jobs.gharchive_etl import flatten_gharchive_events
from spark_jobs.spark_session import get_spark_session


def test_json_ingestor_routes_corrupt_records_to_dlq(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    landing = tmp_path / "landing_json"
    lake = tmp_path / "lake"
    artifacts = tmp_path / "artifacts"
    nosql_db = tmp_path / "nosql" / "state.db"
    landing.mkdir(parents=True)

    monkeypatch.setenv("ESD_NOSQL_PATH", str(nosql_db))
    # Also ensure default SessionStateNoSQLStore inside ingest_json_feeds uses temp path
    import ingestion.lakehouse_storage as ls

    monkeypatch.setattr(ls, "NOSQL_DB_PATH", nosql_db)
    import ingestion.json_ingestor as ji

    monkeypatch.setattr(ji, "SessionStateNoSQLStore", lambda: SessionStateNoSQLStore(local_db_path=nosql_db))

    valid_1 = json.dumps(
        {
            "schema_version": "2.0",
            "order_id": "ord-1",
            "user_id": 1001,
            "user_session": "sess-1",
            "event_ts": "2026-11-20T10:00:00Z",
            "category_l1": "electronics",
            "price_tier": "high",
            "payment": {"gateway": "stripe", "status": "captured", "amount_cents": 25000, "currency": "USD", "latency_ms": 95},
            "device": {"os": "ios", "app_version": "4.12.0"},
        }
    )
    bad_neg = json.dumps(
        {
            "order_id": "ord-2",
            "user_id": 1002,
            "user_session": "sess-2",
            "event_ts": "2026-11-20T10:01:00Z",
            "payment": {"gateway": "stripe", "status": "captured", "amount_cents": -100, "currency": "USD"},
        }
    )
    bad_syntax = '{"order_id": "broken"'

    (landing / "orders_2026-11-20.jsonl").write_text(f"{valid_1}\n{bad_neg}\n{bad_syntax}\n")

    report = ingest_json_feeds(landing_dir=landing, lake_dir=lake, artifacts_dir=artifacts, dlq_alert_threshold=0.05)
    assert report["total_records"] == 3
    assert report["valid_records"] == 1
    assert report["dlq_records"] == 2
    assert report["dlq_spike_alert"] is True
    assert report["error_breakdown"]["NEGATIVE_AMOUNT"] == 1
    assert report["error_breakdown"]["INVALID_JSON_SYNTAX"] == 1

    dlq_file = lake / "quarantine" / "dt=2026-11-20" / "dlq_orders.jsonl"
    assert dlq_file.exists()

    store = SessionStateNoSQLStore(local_db_path=nosql_db)
    doc = store.get_session("sess-1", "2026-11-20")
    assert doc is not None and doc["last_order_id"] == "ord-1"
    assert len(store.query_by_user(1001)) == 1


def test_pyspark_flatten_handles_schema_evolution_and_dedup(tmp_path: Path):
    v1_doc = {
        "schema_version": "1.0",
        "order_id": "ord-10",
        "user_id": 2001,
        "user_session": "sess-10",
        "event_ts": "2026-11-10T12:00:00Z",
        "category_l1": "apparel",
        "price_tier": "mid",
        "payment": {"gateway": "adyen", "status": "authorized", "amount_cents": 8900, "currency": "USD", "latency_ms": 110},
        "device": {"os": "android", "app_version": "4.9.2"},
    }
    # Late-arriving updated v2 retry for the same order_id
    v2_retry = {
        "schema_version": "2.0",
        "order_id": "ord-10",
        "user_id": 2001,
        "user_session": "sess-10",
        "event_ts": "2026-11-10T12:05:00Z",
        "category_l1": "apparel",
        "price_tier": "mid",
        "payment": {"gateway": "adyen", "status": "captured", "amount_cents": 8900, "currency": "USD", "latency_ms": 95},
        "device": {"os": "android", "app_version": "4.12.0"},
        "shipping": {"tier": "two_day", "warehouse": "ca-central-1"},
        "experiments": ["checkout_one_click_v2"],
    }

    json_file = tmp_path / "orders.jsonl"
    json_file.write_text("\n".join([json.dumps(v1_doc), json.dumps(v2_retry)]) + "\n")

    spark = get_spark_session("pytest-flatten-etl", master="local[2]", shuffle_partitions=4)
    try:
        raw_df = spark.read.option("mergeSchema", "true").json(str(json_file))
        flat_df = flatten_and_deduplicate_orders(raw_df)
        rows = flat_df.collect()
        assert len(rows) == 1
        assert rows[0]["payment_status"] == "captured"
        assert rows[0]["shipping_tier"] == "two_day"
        assert rows[0]["experiment_variant"] == "checkout_one_click_v2"
        assert float(rows[0]["amount_usd"]) == pytest.approx(89.0)
    finally:
        spark.stop()


def test_gharchive_from_json_dlq_splitting(tmp_path: Path):
    valid_evt = json.dumps(
        {
            "id": "4380000001",
            "type": "PushEvent",
            "public": True,
            "created_at": "2024-11-15T14:10:00Z",
            "actor": {"id": 99, "login": "github-actions[bot]"},
            "repo": {"id": 500, "name": "org/repo"},
            "org": {"id": 10, "login": "org"},
            "payload": {"push_id": 123, "size": 3},
        }
    )
    corrupt_evt = '{"id": "bad", "actor": {unterminated'
    sample = tmp_path / "sample.json"
    sample.write_text(f"{valid_evt}\n{corrupt_evt}\n")

    spark = get_spark_session("pytest-gharchive", master="local[2]", shuffle_partitions=4)
    try:
        raw_text_df = spark.read.text(str(sample))
        valid_df, corrupt_df = flatten_gharchive_events(raw_text_df)
        v_rows = valid_df.collect()
        c_rows = corrupt_df.collect()
        assert len(v_rows) == 1
        assert v_rows[0]["is_bot"] is True
        assert v_rows[0]["push_commit_count"] == 3
        assert len(c_rows) == 1
        assert c_rows[0]["error_code"] == "PYSPARK_JSON_PARSE_ERROR"
    finally:
        spark.stop()
