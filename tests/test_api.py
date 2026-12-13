"""Integration tests for FastAPI backend endpoints."""

from __future__ import annotations

from pathlib import Path

import duckdb
import pytest
from fastapi.testclient import TestClient

from app.api import app
from diagnostics.fault_injector import generate_clean_hourly_panel, inject_fault_scenario
from modeling.pipeline_runner import run_pipeline


@pytest.fixture()
def populated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = tmp_path / "test_diag.duckdb"
    artifacts_dir = tmp_path / "artifacts"
    artifacts_dir.mkdir(parents=True, exist_ok=True)

    panel = generate_clean_hourly_panel(days=22, seed=21)
    faulted, _, _ = inject_fault_scenario(panel, "funnel_checkout_drop", onset_day=18)

    con = duckdb.connect(str(db_path))
    try:
        con.register("panel_view", faulted)
        con.execute("CREATE TABLE kpi_hourly_slice AS SELECT * FROM panel_view")
    finally:
        con.close()

    monkeypatch.setenv("ESD_DB_PATH", str(db_path))
    monkeypatch.setenv("ESD_ARTIFACTS_DIR", str(artifacts_dir))

    run_pipeline(
        skip_spark=True,
        train_days=12,
        cal_days=5,
        db_path=db_path,
        artifacts_dir=artifacts_dir,
    )
    return db_path, artifacts_dir


def test_api_endpoints_end_to_end(populated_env):
    client = TestClient(app)

    r_health = client.get("/api/health")
    assert r_health.status_code == 200
    assert r_health.json()["status"] == "ok"
    assert r_health.json()["duckdb_exists"] is True

    r_ov = client.get("/api/overview")
    assert r_ov.status_code == 200
    assert len(r_ov.json()["model_benchmarks"]) == 4

    r_inc = client.get("/api/incidents")
    assert r_inc.status_code == 200
    incidents = r_inc.json()["incidents"]
    assert len(incidents) >= 1

    r_slices = client.get("/api/slices")
    assert r_slices.status_code == 200
    slices = r_slices.json()["slices"]
    assert len(slices) >= 5

    r_brand = client.get("/api/brand-slices")
    assert r_brand.status_code == 200
    assert "brand_slices" in r_brand.json()

    r_th = client.get("/api/telemetry-health")
    assert r_th.status_code == 200
    assert "hourly_health" in r_th.json()

    r_lh = client.get("/api/lakehouse")
    assert r_lh.status_code == 200
    assert "query_tuning" in r_lh.json()

    target_slice = slices[0]["slice_id"]
    r_ts = client.get(f"/api/timeseries?slice_id={target_slice}")
    assert r_ts.status_code == 200
    assert len(r_ts.json()["points"]) > 10
