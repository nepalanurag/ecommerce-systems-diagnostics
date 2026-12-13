"""Export static JSON dashboard snapshots for zero-cost serverless hosting (Cloudflare Pages / Vercel)."""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from app.api import app
from spark_jobs.config import ROOT_DIR

SNAPSHOT_DIR = ROOT_DIR / "app" / "frontend" / "public" / "snapshot"


def export_static_snapshots(out_dir: Path = SNAPSHOT_DIR) -> dict[str, int]:
    """Dump all read-only API payloads into public/snapshot/ for static hosting."""
    out_dir.mkdir(parents=True, exist_ok=True)
    ts_dir = out_dir / "timeseries"
    ts_dir.mkdir(parents=True, exist_ok=True)

    client = TestClient(app)
    endpoints = {
        "overview.json": "/api/overview",
        "incidents.json": "/api/incidents",
        "slices.json": "/api/slices",
        "brand_slices.json": "/api/brand-slices",
        "telemetry_health.json": "/api/telemetry-health",
        "lakehouse.json": "/api/lakehouse",
    }

    for fname, route in endpoints.items():
        r = client.get(route)
        r.raise_for_status()
        (out_dir / fname).write_text(json.dumps(r.json()), encoding="utf-8")

    slices_data = json.loads((out_dir / "slices.json").read_text())
    slice_ids = [s["slice_id"] for s in slices_data.get("slices", [])]
    for sid in slice_ids:
        r = client.get(f"/api/timeseries?slice_id={sid}")
        r.raise_for_status()
        safe_name = sid.replace("|", "__") + ".json"
        (ts_dir / safe_name).write_text(json.dumps(r.json()), encoding="utf-8")

    return {"endpoints_exported": len(endpoints), "timeseries_slices_exported": len(slice_ids)}


if __name__ == "__main__":
    print(export_static_snapshots())
