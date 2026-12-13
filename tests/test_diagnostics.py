"""Tests for CUSUM/PELT changepoints, BH-FDR control, waterfall identity, and fault classification."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from diagnostics.changepoint_fdr import (
    benjamini_hochberg_fdr,
    detect_two_sided_cusum,
    screen_daily_brand_slices_with_fdr,
    screen_slices_with_fdr,
)
from diagnostics.fault_injector import generate_clean_hourly_panel, inject_fault_scenario
from diagnostics.root_cause import build_ranked_incident_cards, compute_revenue_waterfall
from modeling.baseline_models import train_and_score_baselines


def test_cusum_detects_step_drop_with_accurate_onset():
    rng = np.random.default_rng(42)
    z = np.concatenate([rng.normal(0.0, 0.7, size=40), rng.normal(-2.8, 0.7, size=30)])
    ts = [f"2026-11-01 {i % 24:02d}:00:00" for i in range(len(z))]
    res = detect_two_sided_cusum(z, ts, k=0.5, h=4.5)

    assert res["triggered"] is True
    assert res["direction"] == "down"
    assert 38 <= int(res["onset_idx"]) <= 42
    assert int(res["detect_idx"]) >= 40


def test_benjamini_hochberg_fdr_monotonicity():
    p_vals = np.array([0.001, 0.008, 0.039, 0.25, 0.80])
    q_vals, rejected = benjamini_hochberg_fdr(p_vals, alpha=0.05)

    assert q_vals[0] <= q_vals[1] <= q_vals[2] <= q_vals[3] <= q_vals[4]
    assert list(rejected) == [True, True, False, False, False]


def test_revenue_waterfall_telescoping_identity():
    panel = generate_clean_hourly_panel(days=22, seed=99)
    faulted, target_slice, _onset = inject_fault_scenario(panel, "funnel_checkout_drop", onset_day=18)
    scored = train_and_score_baselines(faulted, train_days=12, cal_days=5)["scored_df"]

    cal_df = scored[scored["window_role"] == "calibration"]
    mon_df = scored[(scored["window_role"] == "monitoring") & (scored["slice_id"] == target_slice)]
    wf = compute_revenue_waterfall(mon_df, cal_df)

    reconstructed = (
        wf.volume_shift_usd
        + wf.view_to_cart_shift_usd
        + wf.cart_to_purchase_shift_usd
        + wf.aov_shift_usd
    )
    assert reconstructed == pytest.approx(wf.total_delta_usd, abs=0.10)
    assert wf.cart_to_purchase_shift_usd < 0.0


def test_fault_classification_separates_telemetry_bug_from_checkout_drop():
    panel = generate_clean_hourly_panel(days=24, seed=55)

    # 1. Telemetry duplicate-view bug
    dup_df, dup_slice, _ = inject_fault_scenario(panel, "telemetry_duplicate_views", onset_day=20)
    dup_scored = train_and_score_baselines(dup_df, train_days=14, cal_days=5)["scored_df"]
    dup_cp = screen_slices_with_fdr(dup_scored)
    dup_cards = build_ranked_incident_cards(dup_scored, dup_cp)
    matched_dup = [c for c in dup_cards if dup_slice in c.affected_slices]
    assert matched_dup and matched_dup[0].is_data_bug is True
    assert matched_dup[0].classification == "telemetry_duplicate_views"

    # 2. Clean-telemetry checkout drop
    drop_df, drop_slice, _ = inject_fault_scenario(panel, "funnel_checkout_drop", onset_day=20)
    drop_scored = train_and_score_baselines(drop_df, train_days=14, cal_days=5)["scored_df"]
    drop_cp = screen_slices_with_fdr(drop_scored)
    drop_cards = build_ranked_incident_cards(drop_scored, drop_cp)
    matched_drop = [c for c in drop_cards if drop_slice in c.affected_slices]
    assert matched_drop and matched_drop[0].is_data_bug is False
    assert matched_drop[0].classification == "funnel_checkout_drop"


def test_daily_brand_slice_fdr_screening_catches_localized_brand_drop():
    rng = np.random.default_rng(123)
    dates = pd.date_range("2026-11-01", periods=25, freq="D")
    rows = []
    for d_idx, dt in enumerate(dates):
        for brand in ("apple", "samsung", "xiaomi", "nike", "sony"):
            rate = 0.045
            if brand == "apple" and d_idx >= 21:
                rate = 0.012  # Localized checkout drop on apple
            conv = float(np.clip(rng.normal(rate, 0.004), 0.001, 0.2))
            rows.append(
                {
                    "event_date": dt.strftime("%Y-%m-%d"),
                    "category_l1": "electronics",
                    "brand_clean": brand,
                    "price_tier": "high",
                    "sessions": 120,
                    "session_conversion_rate": conv,
                }
            )
    res = screen_daily_brand_slices_with_fdr(pd.DataFrame(rows), cal_end_date="2026-11-20", alpha=0.05)
    flagged = {r.brand_slice_id for r in res if r.fdr_significant}
    assert "electronics|apple|high" in flagged
    assert "electronics|samsung|high" not in flagged
