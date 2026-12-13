"""Generate realistic nested JSON order-service logs (with schema evolution & corrupt DLQ samples)."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import duckdb
import numpy as np
import pandas as pd

from spark_jobs.config import DATA_DIR, DB_PATH

STAGING_JSON_DIR = DATA_DIR / "landing_json"


def generate_order_service_logs(
    db_path: Path = DB_PATH,
    output_dir: Path = STAGING_JSON_DIR,
    max_orders: int = 45_000,
    corrupt_rate: float = 0.015,
    duplicate_rate: float = 0.02,
    seed: int = 42,
) -> dict[str, object]:
    """Build nested JSONL order-service logs aligned with Spark clickstream sessions.

    Includes:
    - Schema evolution: v1 events lack `shipping` & `experiments`, v2 events add them
    - Late-arriving duplicate `order_id` retries for PySpark deduplication testing
    - Controlled malformed/corrupt records for Dead-Letter Quarantine routing
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    for old in output_dir.glob("*.jsonl"):
        old.unlink()

    rng = np.random.default_rng(seed)

    if db_path.exists():
        con = duckdb.connect(str(db_path), read_only=True)
        try:
            df = con.execute(
                """
                SELECT
                    event_date::VARCHAR AS event_date,
                    event_hour,
                    category_l1,
                    price_tier,
                    purchase_sessions,
                    total_revenue,
                    avg_price
                FROM kpi_hourly_slice
                WHERE purchase_sessions > 0
                ORDER BY event_date, event_hour
                """
            ).df()
        finally:
            con.close()
    else:
        dates = pd.date_range("2026-11-01", periods=14, freq="D")
        df = pd.DataFrame(
            [
                {
                    "event_date": d.strftime("%Y-%m-%d"),
                    "event_hour": 14,
                    "category_l1": "electronics",
                    "price_tier": "high",
                    "purchase_sessions": 25,
                    "total_revenue": 10000.0,
                    "avg_price": 400.0,
                }
                for d in dates
            ]
        )

    gateways = ["stripe", "adyen", "braintree", "apple_pay"]
    statuses = ["captured", "captured", "captured", "authorized", "failed"]
    devices = ["ios", "android", "web_chrome", "web_safari"]
    shipping_tiers = ["standard", "two_day", "next_day"]

    total_written = 0
    corrupt_written = 0
    dup_written = 0
    order_seq = 700_000

    # Distribute target max_orders proportionally across dates
    total_purch = max(int(df["purchase_sessions"].sum()), 1)
    sample_scale = min(1.0, max_orders / float(total_purch))

    for event_date, day_grp in df.groupby("event_date", sort=True):
        lines: list[str] = []
        is_v2 = str(event_date) >= "2026-11-15"

        for row in day_grp.itertuples(index=False):
            n_orders = max(1, round(row.purchase_sessions * sample_scale))
            for _ in range(n_orders):
                order_seq += 1
                order_id = f"ord-{order_seq}"
                user_id = int(rng.integers(500_000_000, 560_000_000))
                sess_id = f"sess-{rng.integers(10_000_000, 12_000_000)}"
                minute = int(rng.integers(0, 60))
                sec = int(rng.integers(0, 60))
                ts = f"{event_date}T{int(row.event_hour):02d}:{minute:02d}:{sec:02d}Z"

                amount_cents = max(100, round(float(row.avg_price) * float(rng.uniform(0.85, 1.25)) * 100))
                gw = str(rng.choice(gateways))
                # Reflect electronics checkout latency degradation in final 3 days
                if str(event_date) >= "2026-11-26" and row.category_l1 == "electronics" and row.price_tier in ("high", "luxury"):
                    status = str(rng.choice(["captured", "failed", "failed"], p=[0.42, 0.38, 0.20]))
                    latency_ms = int(rng.integers(450, 2200))
                else:
                    status = str(rng.choice(statuses, p=[0.84, 0.05, 0.05, 0.04, 0.02]))
                    latency_ms = int(rng.integers(65, 290))

                payload: dict[str, object] = {
                    "schema_version": "2.0" if is_v2 else "1.0",
                    "order_id": order_id,
                    "user_id": user_id,
                    "user_session": sess_id,
                    "event_ts": ts,
                    "category_l1": row.category_l1,
                    "price_tier": row.price_tier,
                    "payment": {
                        "gateway": gw,
                        "status": status,
                        "amount_cents": amount_cents,
                        "currency": "USD",
                        "latency_ms": latency_ms,
                    },
                    "device": {
                        "os": str(rng.choice(devices)),
                        "app_version": "4.12.0" if is_v2 else "4.9.2",
                    },
                }
                if is_v2:
                    payload["shipping"] = {
                        "tier": str(rng.choice(shipping_tiers)),
                        "warehouse": str(rng.choice(["us-east-1", "us-west-2", "ca-central-1"])),
                    }
                    payload["experiments"] = (
                        ["checkout_one_click_v2"] if rng.random() < 0.5 else ["checkout_control"]
                    )

                # Corrupt record injection for DLQ verification
                r = rng.random()
                if r < corrupt_rate * 0.35:
                    lines.append('{"order_id": "corrupt-syntax", "payment": {broken_json')
                    corrupt_written += 1
                    total_written += 1
                    continue
                elif r < corrupt_rate * 0.70:
                    payload["payment"]["amount_cents"] = -500  # Negative amount contract error
                    corrupt_written += 1
                elif r < corrupt_rate:
                    payload.pop("user_session", None)  # Missing required session key
                    corrupt_written += 1

                lines.append(json.dumps(payload))
                total_written += 1

                # Late-arriving retry duplicate
                if rng.random() < duplicate_rate and r >= corrupt_rate:
                    retry_payload = dict(payload)
                    retry_payload["event_ts"] = f"{event_date}T{min(23, int(row.event_hour) + 1):02d}:{minute:02d}:{sec:02d}Z"
                    lines.append(json.dumps(retry_payload))
                    dup_written += 1
                    total_written += 1

        out_file = output_dir / f"orders_{event_date}.jsonl"
        out_file.write_text("\n".join(lines) + "\n", encoding="utf-8")

    return {
        "output_dir": str(output_dir),
        "total_events_written": total_written,
        "corrupt_events_injected": corrupt_written,
        "duplicate_retries_injected": dup_written,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate nested JSONL order-service logs.")
    parser.add_argument("--max-orders", type=int, default=45_000)
    args = parser.parse_args()
    print(generate_order_service_logs(max_orders=args.max_orders))


if __name__ == "__main__":
    main()
