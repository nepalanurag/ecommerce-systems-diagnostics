"""Regression tests verifying static snapshot completeness and edge security headers."""

from __future__ import annotations

import json

from app.export_static_snapshot import SNAPSHOT_DIR
from spark_jobs.config import ROOT_DIR


def test_static_snapshot_files_and_slice_timeseries_exist():
    required_files = [
        "overview.json",
        "incidents.json",
        "slices.json",
        "brand_slices.json",
        "telemetry_health.json",
        "lakehouse.json",
    ]
    for fname in required_files:
        path = SNAPSHOT_DIR / fname
        assert path.exists(), f"Missing static snapshot payload: {path}"
        payload = json.loads(path.read_text(encoding="utf-8"))
        assert isinstance(payload, dict) and payload

    overview = json.loads((SNAPSHOT_DIR / "overview.json").read_text(encoding="utf-8"))
    assert len(overview.get("model_benchmarks", [])) == 4

    slices_data = json.loads((SNAPSHOT_DIR / "slices.json").read_text(encoding="utf-8"))
    slices = slices_data.get("slices", [])
    assert len(slices) >= 5

    ts_dir = SNAPSHOT_DIR / "timeseries"
    for item in slices:
        safe_name = item["slice_id"].replace("|", "__") + ".json"
        ts_file = ts_dir / safe_name
        assert ts_file.exists(), f"Missing timeseries snapshot for {item['slice_id']}"
        ts_payload = json.loads(ts_file.read_text(encoding="utf-8"))
        assert len(ts_payload.get("points", [])) > 10


def test_cloudflare_edge_security_headers_configured():
    headers_path = ROOT_DIR / "app" / "frontend" / "public" / "_headers"
    assert headers_path.exists()
    content = headers_path.read_text(encoding="utf-8")
    for directive in (
        "X-Frame-Options: DENY",
        "X-Content-Type-Options: nosniff",
        "Strict-Transport-Security:",
        "Content-Security-Policy:",
        "frame-ancestors 'none'",
    ):
        assert directive in content, f"Missing expected edge security header: {directive}"
