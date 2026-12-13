"""Shared configuration, paths, schemas, and thresholds for the diagnostics platform."""

from __future__ import annotations

import os
from pathlib import Path

from pyspark.sql.types import (
    DoubleType,
    LongType,
    StringType,
    StructField,
    StructType,
    TimestampType,
)

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("ESD_DATA_DIR", ROOT_DIR / "data"))
RAW_DIR = DATA_DIR / "raw"
PARQUET_DIR = DATA_DIR / "parquet" / "events"
ROLLUPS_DIR = DATA_DIR / "parquet" / "rollups"
CATALOG_PATH = DATA_DIR / "raw" / "product_catalog.csv"
ARTIFACTS_DIR = Path(os.environ.get("ESD_ARTIFACTS_DIR", ROOT_DIR / "artifacts"))
DB_PATH = Path(os.environ.get("ESD_DB_PATH", DATA_DIR / "diagnostics.duckdb"))

REES46_SCHEMA = StructType(
    [
        StructField("event_time", TimestampType(), nullable=False),
        StructField("event_type", StringType(), nullable=False),
        StructField("product_id", LongType(), nullable=False),
        StructField("category_id", LongType(), nullable=True),
        StructField("category_code", StringType(), nullable=True),
        StructField("brand", StringType(), nullable=True),
        StructField("price", DoubleType(), nullable=False),
        StructField("user_id", LongType(), nullable=False),
        StructField("user_session", StringType(), nullable=False),
    ]
)

VALID_EVENT_TYPES = ("view", "cart", "purchase", "remove_from_cart")

CONTRACT_THRESHOLDS = {
    "max_null_rate_category_code": 0.25,
    "max_null_rate_brand": 0.25,
    "max_null_rate_user_session": 0.005,
    "max_duplicate_event_rate": 0.03,
    "max_invalid_price_rate": 0.005,
}
