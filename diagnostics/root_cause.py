"""Root-cause classification (telemetry bug vs conversion drop) and additive revenue waterfall."""

from __future__ import annotations

from dataclasses import asdict, dataclass

import numpy as np
import pandas as pd

from diagnostics.changepoint_fdr import SliceChangepointResult


@dataclass
class RevenueWaterfall:
    """Exact additive decomposition of actual minus expected revenue (USD)."""

    expected_revenue_usd: float
    actual_revenue_usd: float
    total_delta_usd: float
    volume_shift_usd: float
    view_to_cart_shift_usd: float
    cart_to_purchase_shift_usd: float
    aov_shift_usd: float


@dataclass
class IncidentCard:
    """Ranked operational incident report for engineering & business partners."""

    incident_id: str
    classification: str  # telemetry_duplicate_views | telemetry_missing_category | funnel_checkout_drop | pricing_mix_shift
    is_data_bug: bool
    severity: str  # critical | high | medium
    title: str
    affected_slices: list[str]
    onset_timestamp: str
    detected_timestamp: str
    min_fdr_q_value: float
    max_cusum_stat: float
    revenue_at_risk_usd: float
    waterfall: dict[str, float]
    telemetry_signals: dict[str, float]
    recommended_action: str


def compute_revenue_waterfall(window_df: pd.DataFrame, cal_baseline_df: pd.DataFrame) -> RevenueWaterfall:
    """Decompose delta revenue across slices into volume, V2C, C2P, and AOV components.

    Satisfies the exact telescoping identity:
      volume_shift + view_to_cart_shift + cart_to_purchase_shift + aov_shift == actual - expected
    """
    if window_df.empty:
        return RevenueWaterfall(0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)

    # Expected baseline funnel rates per slice from clean calibration window
    base_slice = (
        cal_baseline_df.groupby("slice_id", as_index=False)
        .agg(
            exp_sessions_per_hr=("sessions", "mean"),
            exp_v2c=("view_to_cart_rate", "mean"),
            exp_c2p=("cart_to_purchase_rate", "mean"),
            exp_rev=("total_revenue", "sum"),
            exp_purch=("purchase_sessions", "sum"),
        )
    )
    base_slice["exp_aov"] = np.where(
        base_slice["exp_purch"] > 0, base_slice["exp_rev"] / base_slice["exp_purch"], 0.0
    )

    act_slice = (
        window_df.groupby("slice_id", as_index=False)
        .agg(
            hours=("timestamp", "count"),
            act_sessions=("sessions", "sum"),
            act_cart_sessions=("cart_sessions", "sum"),
            act_purch_sessions=("purchase_sessions", "sum"),
            act_rev=("total_revenue", "sum"),
        )
    )
    merged = act_slice.merge(base_slice, on="slice_id", how="left").fillna(0.0)

    n_exp = merged["exp_sessions_per_hr"] * merged["hours"]
    n_act = merged["act_sessions"]
    v2c_exp = merged["exp_v2c"]
    c2p_exp = merged["exp_c2p"]
    aov_exp = merged["exp_aov"]

    v2c_act = np.where(n_act > 0, merged["act_cart_sessions"] / n_act, 0.0)
    c2p_act = np.where(merged["act_cart_sessions"] > 0, merged["act_purch_sessions"] / merged["act_cart_sessions"], 0.0)
    aov_act = np.where(merged["act_purch_sessions"] > 0, merged["act_rev"] / merged["act_purch_sessions"], aov_exp)

    r_exp = n_exp * v2c_exp * c2p_exp * aov_exp
    r_act = merged["act_rev"]

    # Exact telescoping decomposition
    d_vol = (n_act - n_exp) * v2c_exp * c2p_exp * aov_exp
    d_v2c = n_act * (v2c_act - v2c_exp) * c2p_exp * aov_exp
    d_c2p = n_act * v2c_act * (c2p_act - c2p_exp) * aov_exp
    d_aov = n_act * v2c_act * c2p_act * (aov_act - aov_exp)

    # Note: if act_purch_sessions == 0 while r_act == 0, d_aov term vanishes cleanly; sum equals r_act - r_exp
    return RevenueWaterfall(
        expected_revenue_usd=round(float(r_exp.sum()), 2),
        actual_revenue_usd=round(float(r_act.sum()), 2),
        total_delta_usd=round(float((r_act - r_exp).sum()), 2),
        volume_shift_usd=round(float(d_vol.sum()), 2),
        view_to_cart_shift_usd=round(float(d_v2c.sum()), 2),
        cart_to_purchase_shift_usd=round(float(d_c2p.sum()), 2),
        aov_shift_usd=round(float(d_aov.sum()), 2),
    )


def classify_slice_incident(
    slice_mon_df: pd.DataFrame,
    slice_cal_df: pd.DataFrame,
) -> tuple[str, bool, str]:
    """Distinguish telemetry/logging bugs from true conversion or pricing/mix shifts."""
    dup_rate = float(slice_mon_df["duplicate_event_rate"].max()) if not slice_mon_df.empty else 0.0
    miss_cat = float(slice_mon_df["missing_category_rate"].max()) if not slice_mon_df.empty else 0.0

    cal_vps = float(slice_cal_df["views_per_session"].mean()) if not slice_cal_df.empty else 1.5
    mon_vps = float(slice_mon_df["views_per_session"].mean()) if not slice_mon_df.empty else cal_vps
    vps_ratio = mon_vps / max(cal_vps, 1e-4)

    cal_price = float(slice_cal_df["avg_price"].mean()) if not slice_cal_df.empty else 100.0
    mon_price = float(slice_mon_df["avg_price"].mean()) if not slice_mon_df.empty else cal_price
    price_ratio = mon_price / max(cal_price, 1e-4)

    cal_c2p = float(slice_cal_df["cart_to_purchase_rate"].mean()) if not slice_cal_df.empty else 0.25
    mon_c2p = float(slice_mon_df["cart_to_purchase_rate"].mean()) if not slice_mon_df.empty else cal_c2p
    c2p_ratio = mon_c2p / max(cal_c2p, 1e-4)

    if dup_rate >= 0.04 or vps_ratio >= 1.35:
        return (
            "telemetry_duplicate_views",
            True,
            "Page-view SDK / ingestion replay is duplicating view events; deduplicate upstream clickstream before alerting business teams.",
        )
    if miss_cat >= 0.20:
        return (
            "telemetry_missing_category",
            True,
            "Category taxonomy enrichment dropped category_code; roll back recent catalog-tagger deploy and backfill null partitions.",
        )
    if price_ratio >= 1.15 or price_ratio <= 0.85:
        return (
            "pricing_mix_shift",
            False,
            "Significant average price / tier mix shift detected; audit recent pricing promotions or traffic-acquisition mix changes.",
        )
    if c2p_ratio <= 0.78:
        return (
            "funnel_checkout_drop",
            False,
            "Clean telemetry confirms localized cart-to-purchase drop; page checkout/payment gateway owners and inspect recent checkout deploys.",
        )
    return (
        "funnel_checkout_drop",
        False,
        "Statistically significant conversion shift on clean telemetry; inspect funnel step latency and merchandise availability.",
    )


def build_ranked_incident_cards(
    scored_df: pd.DataFrame,
    changepoint_results: list[SliceChangepointResult],
) -> list[IncidentCard]:
    """Group FDR-significant changepoints and transient contract breaches into ranked incident cards."""
    flagged = [r for r in changepoint_results if r.fdr_significant]

    df = scored_df.copy()
    df["timestamp_str"] = pd.to_datetime(df["timestamp"]).dt.strftime("%Y-%m-%d %H:%M:%S")
    cal_df = df[df["window_role"] == "calibration"]
    mon_df = df[df["window_role"] == "monitoring"]

    # Classify each flagged slice first
    grouped: dict[tuple[str, str], list[SliceChangepointResult]] = {}
    slice_actions: dict[tuple[str, str], tuple[bool, str]] = {}
    covered_slices: set[str] = set()

    for res in flagged:
        if res.category_l1 == "unknown":
            continue
        covered_slices.add(res.slice_id)
        s_cal = cal_df[cal_df["slice_id"] == res.slice_id]
        onset = res.cusum_onset_timestamp or mon_df["timestamp_str"].min()
        s_mon = mon_df[(mon_df["slice_id"] == res.slice_id) & (mon_df["timestamp_str"] >= onset)]
        cls_name, is_bug, action = classify_slice_incident(s_mon, s_cal)
        key = (cls_name, res.category_l1)
        grouped.setdefault(key, []).append(res)
        slice_actions[key] = (is_bug, action)

    cards: list[IncidentCard] = []
    for idx, ((cls_name, cat), items) in enumerate(grouped.items(), start=1):
        slice_ids = [it.slice_id for it in items]
        onsets = [it.cusum_onset_timestamp for it in items if it.cusum_onset_timestamp]
        detects = [it.cusum_detect_timestamp for it in items if it.cusum_detect_timestamp]
        onset_ts = min(onsets) if onsets else mon_df["timestamp_str"].min()
        detect_ts = min(detects) if detects else onset_ts

        win_df = mon_df[(mon_df["slice_id"].isin(slice_ids)) & (mon_df["timestamp_str"] >= onset_ts)]
        cal_sub = cal_df[cal_df["slice_id"].isin(slice_ids)]
        wf = compute_revenue_waterfall(win_df, cal_sub)
        is_bug, action = slice_actions[(cls_name, cat)]

        rev_at_risk = round(max(0.0, -wf.total_delta_usd), 2)
        if is_bug and rev_at_risk == 0.0:
            rev_at_risk = round(float(win_df["total_revenue"].sum()), 2)

        max_cusum = max(it.cusum_max_stat for it in items)
        min_q = min(it.fdr_q_value for it in items)
        severity = "critical" if (rev_at_risk >= 5000 or max_cusum >= 12.0) else "high" if max_cusum >= 7.0 else "medium"

        label_map = {
            "telemetry_duplicate_views": "Telemetry Bug: Duplicate View Replay",
            "telemetry_missing_category": "Telemetry Bug: Missing Category Taxonomy",
            "funnel_checkout_drop": "Funnel Regression: Checkout Conversion Drop",
            "pricing_mix_shift": "Commercial Shift: Pricing / Mix Anomaly",
        }
        cards.append(
            IncidentCard(
                incident_id=f"INC-{idx:03d}",
                classification=cls_name,
                is_data_bug=is_bug,
                severity=severity,
                title=f"{label_map.get(cls_name, cls_name)} in {cat}",
                affected_slices=slice_ids,
                onset_timestamp=onset_ts,
                detected_timestamp=detect_ts,
                min_fdr_q_value=float(min_q),
                max_cusum_stat=round(float(max_cusum), 3),
                revenue_at_risk_usd=rev_at_risk,
                waterfall=asdict(wf),
                telemetry_signals={
                    "max_duplicate_event_rate": round(float(win_df["duplicate_event_rate"].max()), 4) if not win_df.empty else 0.0,
                    "max_missing_category_rate": round(float(win_df["missing_category_rate"].max()), 4) if not win_df.empty else 0.0,
                    "mean_views_per_session": round(float(win_df["views_per_session"].mean()), 3) if not win_df.empty else 0.0,
                },
                recommended_action=action,
            )
        )

    # Surface transient telemetry contract breaches (e.g., short-lived duplicate replay bursts)
    if not mon_df.empty:
        breach_df = mon_df[
            (~mon_df["slice_id"].isin(covered_slices))
            & (mon_df["category_l1"] != "unknown")
            & ((mon_df["duplicate_event_rate"] >= 0.08) | (mon_df["missing_category_rate"] >= 0.25))
        ]
        if not breach_df.empty:
            for cat, cat_grp in breach_df.groupby("category_l1"):
                if len(cat_grp) < 3 or int(cat_grp["sessions"].sum()) < 30:
                    continue
                slice_ids = sorted(cat_grp["slice_id"].unique().tolist())
                onset_ts = str(cat_grp["timestamp_str"].min())
                end_ts = str(cat_grp["timestamp_str"].max())
                is_dup = float(cat_grp["duplicate_event_rate"].max()) >= 0.08
                cls_name = "telemetry_duplicate_views" if is_dup else "telemetry_missing_category"
                action = (
                    "Transient duplicate-view replay burst caught by data contracts; deduplicate upstream clickstream before alerting business teams."
                    if is_dup
                    else "Transient category_code null spike caught by data contracts; inspect catalog-tagger deployment."
                )
                cal_sub = cal_df[cal_df["slice_id"].isin(slice_ids)]
                wf = compute_revenue_waterfall(cat_grp, cal_sub)
                cards.append(
                    IncidentCard(
                        incident_id=f"INC-{len(cards) + 1:03d}",
                        classification=cls_name,
                        is_data_bug=True,
                        severity="high",
                        title=f"{'Telemetry Bug: Duplicate View Replay' if is_dup else 'Telemetry Bug: Missing Category Taxonomy'} in {cat}",
                        affected_slices=slice_ids,
                        onset_timestamp=onset_ts,
                        detected_timestamp=end_ts,
                        min_fdr_q_value=0.0,
                        max_cusum_stat=0.0,
                        revenue_at_risk_usd=round(float(cat_grp["total_revenue"].sum()), 2),
                        waterfall=asdict(wf),
                        telemetry_signals={
                            "max_duplicate_event_rate": round(float(cat_grp["duplicate_event_rate"].max()), 4),
                            "max_missing_category_rate": round(float(cat_grp["missing_category_rate"].max()), 4),
                            "mean_views_per_session": round(float(cat_grp["views_per_session"].mean()), 3),
                        },
                        recommended_action=action,
                    )
                )

    return sorted(cards, key=lambda c: (c.is_data_bug, -c.revenue_at_risk_usd, -c.max_cusum_stat))
