"""FastAPI backend serving pipeline metrics, KPI timelines, and incident triage with defense-in-depth."""

from __future__ import annotations

import hmac
import json
import os
import re
import threading
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Any

import duckdb
import httpx
from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from modeling.pipeline_runner import run_pipeline
from spark_jobs.config import ARTIFACTS_DIR, DB_PATH

SLICE_ID_RE = re.compile(r"^[a-z0-9_]+\|[a-z0-9_]+$")
CATEGORY_RE = re.compile(r"^[a-z0-9_]+$")

app = FastAPI(
    title="Unified Event Lakehouse & Diagnostics API",
    version="0.2.0",
    description="Operational telemetry health, conformal baseline timelines, BH-FDR changepoints, and root-cause triage.",
)


def _allowed_origins() -> list[str]:
    raw = os.environ.get("ESD_ALLOWED_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000")
    return [o.strip() for o in raw.split(",") if o.strip() and o.strip() != "*"]


app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins(),
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "CF-Turnstile-Response"],
)


class _SlidingWindowRateLimiter:
    """Thread-safe per-IP sliding-window rate limiter."""

    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def allow(self, key: str, max_requests: int, window_sec: float = 60.0) -> tuple[bool, int]:
        now = time.monotonic()
        cutoff = now - window_sec
        with self._lock:
            q = self._hits[key]
            while q and q[0] < cutoff:
                q.popleft()
            if len(q) >= max_requests:
                retry_after = max(1, int(window_sec - (now - q[0])))
                return False, retry_after
            q.append(now)
            return True, 0


_rate_limiter = _SlidingWindowRateLimiter()


def _positive_int_env(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        parsed = int(raw)
        return parsed if parsed > 0 else default
    except ValueError:
        return default


def _client_ip(request: Request) -> str:
    # Only honor proxy-forwarded headers when running behind an explicitly trusted edge proxy.
    if os.environ.get("ESD_TRUST_PROXY_HEADERS", "0") == "1":
        cf_ip = request.headers.get("CF-Connecting-IP")
        if cf_ip:
            return cf_ip.strip()
        xff = request.headers.get("X-Forwarded-For")
        if xff:
            return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


@app.middleware("http")
async def security_and_rate_limit_middleware(request: Request, call_next):
    # Rate limiting (disabled only when ESD_DISABLE_RATELIMIT=1 for unit tests if needed, enabled by default)
    if os.environ.get("ESD_DISABLE_RATELIMIT", "0") != "1":
        ip = _client_ip(request)
        is_trigger = request.url.path == "/api/pipeline/trigger" and request.method == "POST"
        limit = _positive_int_env("ESD_TRIGGER_RPM" if is_trigger else "ESD_READ_RPM", 3 if is_trigger else 90)
        bucket = f"{ip}:{'trigger' if is_trigger else 'read'}"
        allowed, retry_after = _rate_limiter.allow(bucket, max_requests=limit, window_sec=60.0)
        if not allowed:
            return JSONResponse(
                status_code=429,
                content={"detail": "Rate limit exceeded. Please retry later."},
                headers={"Retry-After": str(retry_after)},
            )

    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    )
    return response


def _get_db_path() -> Path:
    return Path(os.environ.get("ESD_DB_PATH", DB_PATH))


def _get_artifacts_dir() -> Path:
    return Path(os.environ.get("ESD_ARTIFACTS_DIR", ARTIFACTS_DIR))


def _read_json_artifact(filename: str) -> dict[str, Any] | None:
    path = _get_artifacts_dir() / filename
    if not path.exists():
        return None
    return json.loads(path.read_text())


class TriggerRequest(BaseModel):
    cf_turnstile_response: str | None = None


def _verify_turnstile(token: str | None, remote_ip: str) -> None:
    """Verify Cloudflare Turnstile token server-side when TURNSTILE_SECRET is configured."""
    secret = os.environ.get("TURNSTILE_SECRET", "").strip()
    if not secret:
        return
    hostnames = {
        h.strip() for h in os.environ.get("TURNSTILE_HOSTNAMES", "").split(",") if h.strip()
    }
    if not token or len(token) > 2048 or not hostnames:
        raise HTTPException(status_code=403, detail="Bot verification required.")

    try:
        resp = httpx.post(
            "https://challenges.cloudflare.com/turnstile/v0/siteverify",
            data={"secret": secret, "response": token, "remoteip": remote_ip},
            timeout=10.0,
        )
        resp.raise_for_status()
        payload = resp.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(status_code=403, detail="Bot verification failed.") from exc

    if (
        not payload.get("success")
        or payload.get("action") != "pipeline_trigger"
        or payload.get("hostname") not in hostnames
    ):
        raise HTTPException(status_code=403, detail="Bot verification rejected.")


@app.get("/api/health")
def health() -> dict[str, Any]:
    db_path = _get_db_path()
    latest = _read_json_artifact("latest_pipeline_run.json")
    return {
        "status": "ok",
        "duckdb_exists": db_path.exists(),
        "latest_run_id": latest.get("run_id") if latest else None,
        "config_hash": latest.get("config_hash") if latest else None,
        "readonly_demo": os.environ.get("ESD_DEMO_READONLY", "false").lower() == "true",
    }


@app.get("/api/overview")
def overview() -> dict[str, Any]:
    latest = _read_json_artifact("latest_pipeline_run.json") or {}
    contracts = _read_json_artifact("latest_data_contracts.json") or {}
    spark_bench = _read_json_artifact("spark_benchmarks.json") or {}
    fault_bench = _read_json_artifact("fault_benchmark.json") or {}
    gharchive = _read_json_artifact("gharchive_spark_report.json") or {}

    db_path = _get_db_path()
    runs: list[dict[str, Any]] = []
    if db_path.exists():
        con = duckdb.connect(str(db_path), read_only=True)
        try:
            tables = {r[0] for r in con.execute("SHOW TABLES").fetchall()}
            if "pipeline_runs" in tables:
                df_runs = con.execute(
                    "SELECT * FROM pipeline_runs ORDER BY run_timestamp DESC LIMIT 10"
                ).df()
                runs = df_runs.to_dict(orient="records")
        finally:
            con.close()

    return {
        "run_id": latest.get("run_id"),
        "config_hash": latest.get("config_hash"),
        "spark_summary": latest.get("spark_summary", {}),
        "model_benchmarks": latest.get("model_benchmarks", []),
        "drift_summary": latest.get("drift_summary", {}),
        "data_contracts": contracts.get("summary", {}),
        "spark_benchmarks": spark_bench.get("benchmarks", []),
        "fault_benchmark": fault_bench.get("metrics", {}),
        "detector_comparison": fault_bench.get("detector_comparison", {}),
        "gharchive_spark": gharchive,
        "recent_runs": runs,
    }


@app.get("/api/incidents")
def incidents() -> dict[str, Any]:
    latest = _read_json_artifact("latest_pipeline_run.json")
    if latest and "incident_cards" in latest:
        return {"incidents": latest["incident_cards"]}

    db_path = _get_db_path()
    if not db_path.exists():
        return {"incidents": []}

    con = duckdb.connect(str(db_path), read_only=True)
    try:
        tables = {r[0] for r in con.execute("SHOW TABLES").fetchall()}
        if "incident_cards" not in tables:
            return {"incidents": []}
        rows = con.execute("SELECT payload_json FROM incident_cards").fetchall()
        return {"incidents": [json.loads(r[0]) for r in rows]}
    finally:
        con.close()


@app.get("/api/slices")
def slices() -> dict[str, Any]:
    latest = _read_json_artifact("latest_pipeline_run.json")
    if not latest:
        return {"slices": []}
    return {"slices": latest.get("all_slices_screening", [])}


@app.get("/api/brand-slices")
def brand_slices() -> dict[str, Any]:
    latest = _read_json_artifact("latest_pipeline_run.json")
    if not latest:
        return {"brand_slices": []}
    return {"brand_slices": latest.get("brand_slices_screening", [])}


@app.get("/api/timeseries")
def timeseries(
    slice_id: str | None = Query(default=None, max_length=64, description="Slice ID formatted as category_l1|price_tier"),
    category_l1: str | None = Query(default=None, max_length=32),
) -> dict[str, Any]:
    if slice_id is not None and not SLICE_ID_RE.match(slice_id):
        raise HTTPException(status_code=400, detail="Invalid slice_id format.")
    if category_l1 is not None and not CATEGORY_RE.match(category_l1):
        raise HTTPException(status_code=400, detail="Invalid category_l1 format.")

    db_path = _get_db_path()
    if not db_path.exists():
        raise HTTPException(status_code=404, detail="DuckDB store not initialized.")

    con = duckdb.connect(str(db_path), read_only=True)
    try:
        tables = {r[0] for r in con.execute("SHOW TABLES").fetchall()}
        if "scored_hourly_kpis" not in tables:
            raise HTTPException(status_code=404, detail="scored_hourly_kpis table not found.")

        if slice_id:
            df = con.execute(
                """
                SELECT
                    strftime(timestamp, '%Y-%m-%d %H:%M:%S') AS timestamp,
                    event_date,
                    event_hour,
                    slice_id,
                    category_l1,
                    price_tier,
                    window_role,
                    sessions,
                    views,
                    cart_sessions,
                    purchase_sessions,
                    total_revenue,
                    session_conversion_rate_actual AS conv_actual,
                    session_conversion_rate_pred AS conv_pred,
                    session_conversion_rate_lower_90 AS conv_lower,
                    session_conversion_rate_upper_90 AS conv_upper,
                    session_conversion_rate_z AS conv_z,
                    revenue_per_session_actual AS rps_actual,
                    revenue_per_session_pred AS rps_pred,
                    cart_to_purchase_rate,
                    view_to_cart_rate,
                    duplicate_event_rate,
                    missing_category_rate
                FROM scored_hourly_kpis
                WHERE slice_id = ?
                ORDER BY timestamp ASC
                """,
                [slice_id],
            ).df()
        else:
            where_clause = "WHERE category_l1 = ?" if category_l1 else ""
            params = [category_l1] if category_l1 else []
            df = con.execute(
                f"""
                SELECT
                    strftime(timestamp, '%Y-%m-%d %H:%M:%S') AS timestamp,
                    event_date,
                    event_hour,
                    window_role,
                    SUM(sessions) AS sessions,
                    SUM(views) AS views,
                    SUM(cart_sessions) AS cart_sessions,
                    SUM(purchase_sessions) AS purchase_sessions,
                    SUM(total_revenue) AS total_revenue,
                    SUM(purchase_sessions) * 1.0 / GREATEST(SUM(sessions), 1) AS conv_actual,
                    SUM(session_conversion_rate_pred * sessions) * 1.0 / GREATEST(SUM(sessions), 1) AS conv_pred,
                    SUM(session_conversion_rate_lower_90 * sessions) * 1.0 / GREATEST(SUM(sessions), 1) AS conv_lower,
                    SUM(session_conversion_rate_upper_90 * sessions) * 1.0 / GREATEST(SUM(sessions), 1) AS conv_upper,
                    AVG(session_conversion_rate_z) AS conv_z,
                    SUM(total_revenue) * 1.0 / GREATEST(SUM(sessions), 1) AS rps_actual,
                    SUM(revenue_per_session_pred * sessions) * 1.0 / GREATEST(SUM(sessions), 1) AS rps_pred,
                    SUM(purchase_sessions) * 1.0 / GREATEST(SUM(cart_sessions), 1) AS cart_to_purchase_rate,
                    SUM(cart_sessions) * 1.0 / GREATEST(SUM(sessions), 1) AS view_to_cart_rate,
                    MAX(duplicate_event_rate) AS duplicate_event_rate,
                    MAX(missing_category_rate) AS missing_category_rate
                FROM scored_hourly_kpis
                {where_clause}
                GROUP BY timestamp, event_date, event_hour, window_role
                ORDER BY timestamp ASC
                """,
                params,
            ).df()
    finally:
        con.close()

    return {"points": df.to_dict(orient="records")}


@app.get("/api/telemetry-health")
def telemetry_health() -> dict[str, Any]:
    contracts = _read_json_artifact("latest_data_contracts.json")
    if contracts:
        return {
            "summary": contracts.get("summary", {}),
            "hourly_health": contracts.get("hourly_health", []),
        }
    return {"summary": {}, "hourly_health": []}


@app.get("/api/lakehouse")
def lakehouse_summary() -> dict[str, Any]:
    return {
        "ingestion_dlq": _read_json_artifact("latest_ingestion_dlq.json") or {},
        "observability": _read_json_artifact("latest_observability.json") or {},
        "query_tuning": _read_json_artifact("query_tuning.json") or {},
        "postgres_tuning": _read_json_artifact("postgres_tuning.json") or {},
        "gharchive_spark": _read_json_artifact("gharchive_spark_report.json") or {},
    }


@app.post("/api/pipeline/trigger")
def trigger_pipeline(
    request: Request,
    body: TriggerRequest | None = None,
    authorization: str | None = Header(default=None),
    cf_turnstile_response: str | None = Header(default=None, alias="CF-Turnstile-Response"),
) -> dict[str, Any]:
    if os.environ.get("ESD_DEMO_READONLY", "false").lower() == "true":
        raise HTTPException(status_code=403, detail="Pipeline re-runs are disabled in read-only demo mode.")

    expected_token = os.environ.get("ESD_ADMIN_TOKEN", "").strip()
    if expected_token:
        provided = (authorization or "").removeprefix("Bearer ").strip()
        if not provided or not hmac.compare_digest(provided, expected_token):
            raise HTTPException(status_code=401, detail="Unauthorized trigger request.")

    token = cf_turnstile_response or (body.cf_turnstile_response if body else None)
    _verify_turnstile(token, _client_ip(request))

    res = run_pipeline(skip_spark=True, db_path=_get_db_path(), artifacts_dir=_get_artifacts_dir())
    return {
        "run_id": res["run_id"],
        "config_hash": res["config_hash"],
        "incidents_flagged": len(res["incident_cards"]),
    }
