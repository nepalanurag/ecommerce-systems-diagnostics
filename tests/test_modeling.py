"""Tests for walk-forward baseline modeling, causal lags, and split-conformal intervals."""

from __future__ import annotations

import numpy as np

from diagnostics.fault_injector import generate_clean_hourly_panel
from modeling.baseline_models import prepare_hourly_features, train_and_score_baselines


def test_prepare_hourly_features_strictly_causal():
    panel = generate_clean_hourly_panel(days=10, seed=7)
    feat_orig = prepare_hourly_features(panel)

    # Corrupt the final day's conversion rate and ensure earlier rows' lag/rolling features are untouched
    corrupted = panel.copy()
    last_date = corrupted["event_date"].max()
    corrupted.loc[corrupted["event_date"] == last_date, "session_conversion_rate"] = 0.999
    feat_corr = prepare_hourly_features(corrupted)

    early_mask = feat_orig["event_date"] < last_date
    assert np.allclose(
        feat_orig.loc[early_mask, "session_conversion_rate_lag24"].to_numpy(),
        feat_corr.loc[early_mask, "session_conversion_rate_lag24"].to_numpy(),
    )
    assert np.allclose(
        feat_orig.loc[early_mask, "session_conversion_rate_roll72"].to_numpy(),
        feat_corr.loc[early_mask, "session_conversion_rate_roll72"].to_numpy(),
    )


def test_train_and_score_baselines_conformal_coverage():
    panel = generate_clean_hourly_panel(days=20, seed=11)
    res = train_and_score_baselines(panel, train_days=12, cal_days=4, alpha=0.10)

    benchmarks = res["benchmarks"]
    assert len(benchmarks) == 4  # 2 targets x 2 model families
    for m in benchmarks:
        assert 0.78 <= m["conformal_coverage_90"] <= 1.0
        assert m["rmse"] > 0.0

    scored = res["scored_df"]
    assert (scored["session_conversion_rate_lower_90"] <= scored["session_conversion_rate_pred"]).all()
    assert (scored["session_conversion_rate_pred"] <= scored["session_conversion_rate_upper_90"]).all()
