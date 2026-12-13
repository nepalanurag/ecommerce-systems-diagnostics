"""Sequential change-point detection (CUSUM + PELT) with Benjamini-Hochberg FDR control."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd
import ruptures as rpt
from scipy import stats


@dataclass
class SliceChangepointResult:
    """Changepoint & statistical significance assessment for one monitored slice."""

    slice_id: str
    category_l1: str
    price_tier: str
    cusum_triggered: bool
    cusum_direction: str  # "down" | "up" | "none"
    cusum_onset_timestamp: str | None
    cusum_detect_timestamp: str | None
    cusum_max_stat: float
    pelt_changepoints: list[str]
    stouffer_z: float
    p_value: float
    fdr_q_value: float
    fdr_significant: bool


def detect_two_sided_cusum(
    z_values: np.ndarray,
    timestamps: list[str],
    k: float = 0.5,
    h: float = 4.5,
) -> dict[str, object]:
    """Run two-sided sequential CUSUM on standardized residual z-scores.

    Backtracks onset to the last zero crossing before threshold breach.
    """
    n = len(z_values)
    s_pos = 0.0
    s_neg = 0.0
    last_zero_pos = 0
    last_zero_neg = 0
    max_stat = 0.0
    detect_idx: int | None = None
    onset_idx: int | None = None
    direction = "none"

    for i in range(n):
        z = float(np.clip(z_values[i], -8.0, 8.0))
        if s_pos == 0.0:
            last_zero_pos = i
        if s_neg == 0.0:
            last_zero_neg = i

        s_pos = max(0.0, s_pos + z - k)
        s_neg = max(0.0, s_neg - z - k)
        cur_max = max(s_pos, s_neg)
        max_stat = max(max_stat, cur_max)

        if detect_idx is None:
            if s_neg > h:
                detect_idx = i
                onset_idx = last_zero_neg
                direction = "down"
            elif s_pos > h:
                detect_idx = i
                onset_idx = last_zero_pos
                direction = "up"

    return {
        "triggered": detect_idx is not None,
        "direction": direction,
        "onset_idx": onset_idx,
        "detect_idx": detect_idx,
        "onset_timestamp": timestamps[onset_idx] if onset_idx is not None else None,
        "detect_timestamp": timestamps[detect_idx] if detect_idx is not None else None,
        "max_stat": round(float(max_stat), 4),
    }


def detect_pelt_changepoints(
    z_values: np.ndarray,
    timestamps: list[str],
    min_size: int = 4,
    penalty_scale: float = 3.5,
) -> list[str]:
    """Identify structural breaks using PELT (Pruned Exact Linear Time)."""
    n = len(z_values)
    if n < max(12, 2 * min_size + 2):
        return []
    signal = np.clip(z_values, -8.0, 8.0).reshape(-1, 1)
    pen = penalty_scale * float(np.log(max(n, 2)))
    algo = rpt.Pelt(model="l2", min_size=min_size, jump=1).fit(signal)
    bkps = algo.predict(pen=pen)
    # ruptures appends len(signal) as final endpoint
    return [timestamps[idx] for idx in bkps[:-1] if 0 < idx < n]


def benjamini_hochberg_fdr(p_values: np.ndarray, alpha: float = 0.05) -> tuple[np.ndarray, np.ndarray]:
    """Compute Benjamini-Hochberg adjusted q-values and rejection mask."""
    m = len(p_values)
    if m == 0:
        return np.array([], dtype=float), np.array([], dtype=bool)
    order = np.argsort(p_values)
    ranked_p = p_values[order]
    ranks = np.arange(1, m + 1, dtype=float)
    raw_q = ranked_p * m / ranks
    # Enforce monotonicity from largest rank down to smallest
    monotone_q = np.minimum.accumulate(raw_q[::-1])[::-1]
    monotone_q = np.clip(monotone_q, 0.0, 1.0)

    q_values = np.empty(m, dtype=float)
    q_values[order] = monotone_q
    rejected = q_values <= alpha
    return q_values, rejected


def screen_slices_with_fdr(
    scored_df: pd.DataFrame,
    metric_col: str = "session_conversion_rate_z",
    alpha: float = 0.05,
    cusum_k: float = 0.5,
    cusum_h: float = 6.0,
    min_mean_sessions: float = 5.0,
) -> list[SliceChangepointResult]:
    """Run CUSUM + PELT across all slices and apply BH-FDR control on unbiased post-trigger residuals."""
    mon = scored_df[scored_df["window_role"] == "monitoring"].copy()
    if mon.empty:
        mon = scored_df.copy()

    mon["timestamp_str"] = pd.to_datetime(mon["timestamp"]).dt.strftime("%Y-%m-%d %H:%M:%S")
    mon = mon.sort_values(["slice_id", "timestamp_str"])

    raw_results = []
    p_vals = []

    for slice_id, grp in mon.groupby("slice_id", sort=True):
        mean_sess = float(grp["sessions"].mean()) if "sessions" in grp.columns else 100.0
        if mean_sess < min_mean_sessions:
            continue
        z_arr = grp[metric_col].to_numpy(dtype=float)
        ts_list = grp["timestamp_str"].tolist()
        cat = str(grp["category_l1"].iloc[0])
        tier = str(grp["price_tier"].iloc[0])

        cusum = detect_two_sided_cusum(z_arr, ts_list, k=cusum_k, h=cusum_h)
        pelt_bkps = detect_pelt_changepoints(z_arr, ts_list)

        # Post-stopping-time unbiased inference: evaluate residuals strictly AFTER detect_idx
        # so crossing the CUSUM boundary does not bias the BH-FDR p-value under the null.
        if cusum["detect_idx"] is not None:
            det_i = int(cusum["detect_idx"])
            post = z_arr[det_i + 1 :]
            if len(post) >= 3:
                seg = np.clip(post, -4.5, 4.5)
            else:
                seg = np.clip(z_arr[int(cusum["onset_idx"]) :], -4.5, 4.5)
        else:
            seg = np.clip(z_arr[-min(24, len(z_arr)) :], -4.5, 4.5)

        stouffer_z = float(np.sum(seg) / np.sqrt(max(len(seg), 1)))
        p_val = float(2.0 * stats.norm.sf(abs(stouffer_z)))
        # Guard underflow while keeping ranking resolution
        p_val = max(p_val, 1e-15)

        p_vals.append(p_val)
        raw_results.append(
            {
                "slice_id": str(slice_id),
                "category_l1": cat,
                "price_tier": tier,
                "cusum": cusum,
                "pelt_bkps": pelt_bkps,
                "stouffer_z": round(stouffer_z, 4),
                "p_value": p_val,
            }
        )

    q_vals, rejected = benjamini_hochberg_fdr(np.array(p_vals, dtype=float), alpha=alpha)

    results: list[SliceChangepointResult] = []
    for idx, item in enumerate(raw_results):
        cusum = item["cusum"]
        # Require both statistical FDR significance AND sequential CUSUM trigger (or strong PELT + FDR)
        is_sig = bool(rejected[idx]) and bool(cusum["triggered"])
        results.append(
            SliceChangepointResult(
                slice_id=item["slice_id"],
                category_l1=item["category_l1"],
                price_tier=item["price_tier"],
                cusum_triggered=bool(cusum["triggered"]),
                cusum_direction=str(cusum["direction"]),
                cusum_onset_timestamp=cusum["onset_timestamp"],
                cusum_detect_timestamp=cusum["detect_timestamp"],
                cusum_max_stat=float(cusum["max_stat"]),
                pelt_changepoints=item["pelt_bkps"],
                stouffer_z=item["stouffer_z"],
                p_value=float(item["p_value"]),
                fdr_q_value=float(q_vals[idx]),
                fdr_significant=is_sig,
            )
        )

    return sorted(results, key=lambda r: (not r.fdr_significant, r.fdr_q_value, -r.cusum_max_stat))


@dataclass
class BrandSliceScreeningResult:
    """BH-FDR changepoint screening result for a daily category x brand x price_tier slice."""

    brand_slice_id: str
    category_l1: str
    brand_clean: str
    price_tier: str
    mean_daily_sessions: float
    baseline_conv_rate: float
    monitoring_conv_rate: float
    cusum_triggered: bool
    cusum_max_stat: float
    onset_date: str | None
    stouffer_z: float
    p_value: float
    fdr_q_value: float
    fdr_significant: bool


def screen_daily_brand_slices_with_fdr(
    daily_brand_df: pd.DataFrame,
    cal_end_date: str,
    alpha: float = 0.05,
    cusum_k: float = 0.5,
    cusum_h: float = 3.5,
    min_mean_daily_sessions: float = 10.0,
) -> list[BrandSliceScreeningResult]:
    """Screen dozens/hundreds of category x brand x price_tier daily slices with BH-FDR control."""
    if daily_brand_df.empty:
        return []

    df = daily_brand_df.copy()
    df["event_date_str"] = pd.to_datetime(df["event_date"]).dt.strftime("%Y-%m-%d")
    df["brand_slice_id"] = (
        df["category_l1"].astype(str)
        + "|"
        + df["brand_clean"].astype(str)
        + "|"
        + df["price_tier"].astype(str)
    )

    raw_items = []
    p_vals = []

    for bsid, grp in df.groupby("brand_slice_id", sort=True):
        grp = grp.sort_values("event_date_str")
        base = grp[grp["event_date_str"] <= cal_end_date]
        mon = grp[grp["event_date_str"] > cal_end_date]
        if len(base) < 7 or len(mon) < 3:
            continue
        mean_sess = float(grp["sessions"].mean())
        if mean_sess < min_mean_daily_sessions:
            continue

        base_rates = base["session_conversion_rate"].to_numpy(dtype=float)
        base_mean = float(np.mean(base_rates))
        # Use empirical std floored by binomial sampling std so stable slices stay calibrated
        binom_std = float(np.sqrt(max(base_mean * (1.0 - base_mean), 1e-4) / max(mean_sess, 1.0)))
        base_std = max(float(np.std(base_rates)), binom_std, 1e-3)

        mon_rates = mon["session_conversion_rate"].to_numpy(dtype=float)
        z_arr = (mon_rates - base_mean) / base_std
        ts_list = mon["event_date_str"].tolist()

        cusum = detect_two_sided_cusum(z_arr, ts_list, k=cusum_k, h=cusum_h)
        if cusum["detect_idx"] is not None:
            det_i = int(cusum["detect_idx"])
            post = z_arr[det_i + 1 :]
            seg = np.clip(post if len(post) >= 2 else z_arr[int(cusum["onset_idx"]) :], -4.5, 4.5)
        else:
            seg = np.clip(z_arr, -4.5, 4.5)

        stouffer_z = float(np.sum(seg) / np.sqrt(max(len(seg), 1)))
        p_val = max(float(2.0 * stats.norm.sf(abs(stouffer_z))), 1e-15)
        p_vals.append(p_val)
        raw_items.append(
            {
                "brand_slice_id": str(bsid),
                "category_l1": str(grp["category_l1"].iloc[0]),
                "brand_clean": str(grp["brand_clean"].iloc[0]),
                "price_tier": str(grp["price_tier"].iloc[0]),
                "mean_daily_sessions": round(mean_sess, 1),
                "baseline_conv_rate": round(base_mean, 4),
                "monitoring_conv_rate": round(float(np.mean(mon_rates)), 4),
                "cusum": cusum,
                "stouffer_z": round(stouffer_z, 4),
                "p_value": p_val,
            }
        )

    q_vals, rejected = benjamini_hochberg_fdr(np.array(p_vals, dtype=float), alpha=alpha)
    results = []
    for idx, item in enumerate(raw_items):
        cusum = item["cusum"]
        is_sig = bool(rejected[idx]) and bool(cusum["triggered"])
        results.append(
            BrandSliceScreeningResult(
                brand_slice_id=item["brand_slice_id"],
                category_l1=item["category_l1"],
                brand_clean=item["brand_clean"],
                price_tier=item["price_tier"],
                mean_daily_sessions=item["mean_daily_sessions"],
                baseline_conv_rate=item["baseline_conv_rate"],
                monitoring_conv_rate=item["monitoring_conv_rate"],
                cusum_triggered=bool(cusum["triggered"]),
                cusum_max_stat=float(cusum["max_stat"]),
                onset_date=cusum["onset_timestamp"],
                stouffer_z=item["stouffer_z"],
                p_value=item["p_value"],
                fdr_q_value=float(q_vals[idx]),
                fdr_significant=is_sig,
            )
        )
    return sorted(results, key=lambda r: (not r.fdr_significant, r.fdr_q_value, -r.cusum_max_stat))
