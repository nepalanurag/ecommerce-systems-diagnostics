"""Multi-source JSON ingestion service with JSON Schema validation, DLQ routing, and NoSQL state sync."""

from __future__ import annotations

import argparse
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator

from ingestion.lakehouse_storage import (
    LAKE_DIR,
    MedallionLakeStorage,
    SessionStateNoSQLStore,
)
from ingestion.order_log_generator import STAGING_JSON_DIR
from spark_jobs.config import ARTIFACTS_DIR

ORDER_LOG_SCHEMA = {
    "type": "object",
    "required": ["order_id", "user_id", "user_session", "event_ts", "payment"],
    "properties": {
        "schema_version": {"type": "string"},
        "order_id": {"type": "string", "minLength": 1},
        "user_id": {"type": "integer", "minimum": 1},
        "user_session": {"type": "string", "minLength": 1},
        "event_ts": {"type": "string", "minLength": 10},
        "category_l1": {"type": "string"},
        "price_tier": {"type": "string"},
        "payment": {
            "type": "object",
            "required": ["gateway", "status", "amount_cents", "currency"],
            "properties": {
                "gateway": {"type": "string"},
                "status": {"type": "string", "enum": ["captured", "authorized", "failed", "refunded"]},
                "amount_cents": {"type": "integer", "minimum": 1},
                "currency": {"type": "string", "enum": ["USD", "CAD"]},
                "latency_ms": {"type": "integer", "minimum": 0},
            },
        },
    },
}

_VALIDATOR = Draft202012Validator(ORDER_LOG_SCHEMA)


def _classify_error(payload: dict[str, Any]) -> str:
    if not payload.get("user_session"):
        return "MISSING_SESSION_KEY"
    pay = payload.get("payment")
    if isinstance(pay, dict) and isinstance(pay.get("amount_cents"), int) and pay["amount_cents"] <= 0:
        return "NEGATIVE_AMOUNT"
    return "SCHEMA_VALIDATION_ERROR"


def ingest_json_feeds(
    landing_dir: Path = STAGING_JSON_DIR,
    lake_dir: Path = LAKE_DIR,
    artifacts_dir: Path = ARTIFACTS_DIR,
    dlq_alert_threshold: float = 0.03,
) -> dict[str, Any]:
    """Validate nested JSON logs, route malformed records to quarantine/, and sync NoSQL session state."""
    lake = MedallionLakeStorage(base_dir=lake_dir)
    nosql = SessionStateNoSQLStore()

    files = sorted(landing_dir.glob("orders_*.jsonl"))
    if not files:
        raise FileNotFoundError(f"No orders_*.jsonl files found in {landing_dir}")

    total_records = 0
    valid_records = 0
    dlq_records = 0
    error_counts: dict[str, int] = {}
    nosql_batch: list[dict[str, Any]] = []

    for fpath in files:
        # Derive date partition from filename orders_YYYY-MM-DD.jsonl
        dt_part = fpath.stem.replace("orders_", "")
        valid_lines: list[str] = []
        dlq_lines: list[str] = []

        for line_no, raw_line in enumerate(fpath.read_text(encoding="utf-8").splitlines(), start=1):
            if not raw_line.strip():
                continue
            total_records += 1
            try:
                doc = json.loads(raw_line)
            except json.JSONDecodeError as exc:
                dlq_records += 1
                code = "INVALID_JSON_SYNTAX"
                error_counts[code] = error_counts.get(code, 0) + 1
                dlq_lines.append(
                    json.dumps(
                        {
                            "error_code": code,
                            "error_detail": str(exc),
                            "source_file": fpath.name,
                            "line_number": line_no,
                            "raw_payload": raw_line,
                        }
                    )
                )
                continue

            errors = list(_VALIDATOR.iter_errors(doc))
            if errors:
                dlq_records += 1
                code = _classify_error(doc)
                error_counts[code] = error_counts.get(code, 0) + 1
                dlq_lines.append(
                    json.dumps(
                        {
                            "error_code": code,
                            "error_detail": errors[0].message,
                            "source_file": fpath.name,
                            "line_number": line_no,
                            "raw_payload": doc,
                        }
                    )
                )
                continue

            valid_records += 1
            valid_lines.append(json.dumps(doc))
            nosql_batch.append(
                {
                    "user_session": doc["user_session"],
                    "event_date": dt_part,
                    "user_id": int(doc["user_id"]),
                    "last_event_ts": doc["event_ts"],
                    "last_order_id": doc["order_id"],
                    "payment_status": doc["payment"]["status"],
                    "gateway": doc["payment"]["gateway"],
                    "device_os": doc.get("device", {}).get("os", "unknown"),
                }
            )

        if valid_lines:
            lake.write_text("raw", f"order_logs/dt={dt_part}/orders.jsonl", "\n".join(valid_lines) + "\n")
        if dlq_lines:
            lake.write_text("quarantine", f"dt={dt_part}/dlq_orders.jsonl", "\n".join(dlq_lines) + "\n")

    nosql_upserted = nosql.put_batch(nosql_batch)
    dlq_rate = dlq_records / max(total_records, 1)
    dlq_alert = dlq_rate > dlq_alert_threshold

    report = {
        "run_timestamp": datetime.now(UTC).isoformat(),
        "files_processed": len(files),
        "total_records": total_records,
        "valid_records": valid_records,
        "dlq_records": dlq_records,
        "dlq_rate": round(dlq_rate, 6),
        "dlq_spike_alert": dlq_alert,
        "error_breakdown": error_counts,
        "nosql_sessions_upserted": nosql_upserted,
        "nosql_total_documents": nosql.count_items(),
    }

    artifacts_dir.mkdir(parents=True, exist_ok=True)
    (artifacts_dir / "latest_ingestion_dlq.json").write_text(json.dumps(report, indent=2))
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Ingest nested JSON logs with schema gate and DLQ.")
    parser.add_argument("--landing-dir", type=Path, default=STAGING_JSON_DIR)
    args = parser.parse_args()
    print(json.dumps(ingest_json_feeds(landing_dir=args.landing_dir), indent=2))


if __name__ == "__main__":
    main()
