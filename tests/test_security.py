"""Security, rate-limiting, input validation, and auth tests for FastAPI endpoints."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.api import _rate_limiter, app


@pytest.fixture(autouse=True)
def reset_rate_limiter():
    _rate_limiter._hits.clear()
    yield
    _rate_limiter._hits.clear()


def test_security_headers_and_input_validation():
    client = TestClient(app)
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    assert r.headers["X-Frame-Options"] == "DENY"
    assert "frame-ancestors 'none'" in r.headers["Content-Security-Policy"]

    # Reject malformed slice_id characters
    bad = client.get("/api/timeseries?slice_id=electronics;DROP%20TABLE")
    assert bad.status_code == 400


def test_trigger_requires_admin_token_and_readonly_blocks(monkeypatch: pytest.MonkeyPatch):
    client = TestClient(app)

    monkeypatch.setenv("ESD_DEMO_READONLY", "true")
    r_ro = client.post("/api/pipeline/trigger")
    assert r_ro.status_code == 403

    monkeypatch.setenv("ESD_DEMO_READONLY", "false")
    monkeypatch.setenv("ESD_ADMIN_TOKEN", "super-secret-token")
    r_unauth = client.post("/api/pipeline/trigger")
    assert r_unauth.status_code == 401

    r_bad = client.post("/api/pipeline/trigger", headers={"Authorization": "Bearer wrong"})
    assert r_bad.status_code == 401


def test_rate_limiter_enforces_429(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ESD_DISABLE_RATELIMIT", "0")
    monkeypatch.setenv("ESD_READ_RPM", "3")
    client = TestClient(app)

    for _ in range(3):
        assert client.get("/api/health").status_code == 200
    blocked = client.get("/api/health")
    assert blocked.status_code == 429
    assert "Retry-After" in blocked.headers


def test_spoofed_proxy_headers_do_not_bypass_rate_limit_by_default(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ESD_DISABLE_RATELIMIT", "0")
    monkeypatch.setenv("ESD_READ_RPM", "2")
    monkeypatch.delenv("ESD_TRUST_PROXY_HEADERS", raising=False)
    client = TestClient(app)

    assert client.get("/api/health", headers={"CF-Connecting-IP": "198.51.100.10"}).status_code == 200
    assert client.get("/api/health", headers={"CF-Connecting-IP": "198.51.100.11"}).status_code == 200
    blocked = client.get("/api/health", headers={"CF-Connecting-IP": "198.51.100.12"})
    assert blocked.status_code == 429


def test_trusted_proxy_headers_isolate_rate_limits_when_enabled(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("ESD_DISABLE_RATELIMIT", "0")
    monkeypatch.setenv("ESD_READ_RPM", "1")
    monkeypatch.setenv("ESD_TRUST_PROXY_HEADERS", "1")
    client = TestClient(app)

    assert client.get("/api/health", headers={"CF-Connecting-IP": "198.51.100.10"}).status_code == 200
    assert client.get("/api/health", headers={"CF-Connecting-IP": "198.51.100.10"}).status_code == 429
    # Different verified client behind trusted Cloudflare proxy gets its own bucket
    assert client.get("/api/health", headers={"CF-Connecting-IP": "198.51.100.11"}).status_code == 200
