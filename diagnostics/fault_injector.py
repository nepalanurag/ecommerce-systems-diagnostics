"""Controlled fault-injection & flash-sale stress benchmark comparing Naive, Uncalibrated, and BH-FDR detectors."""

from __future__ import annotations

import argparse
import json
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
import pandas as pd

from diagnostics.changepoint_fdr import detect_two_sided_cusum, screen_slices_with_fdr
from diagnostics.root_cause import build_ranked_incident_cards
from modeling.baseline_models import train_and_score_baselines
from spark_jobs.config import ARTIFACTS_DIR

BENCHMARK_SLICES = [
    ("electronics", "mid", 140, 0.16, 0.28, 120.0),
    ("electronics", "high", 110, 0.15, 0.27, 420.0),
    ("electronics", "luxury", 65, 0.11, 0.22, 920.0),
    ("appliances", "mid", 95, 0.14, 0.25, 130.0),
    ("appliances", "high", 60, 0.12, 0.23, 350.0),
    ("apparel", "low", 120, 0.19, 0.31, 35.0),
    ("apparel", "mid", 90, 0.18, 0.30, 95.0),
    ("computers", "high", 55, 0.12, 0.22, 480.0),
    ("computers", "luxury", 50, 0.10, 0.20, 1050.0),
    ("furniture", "mid", 45, 0.11, 0.21, 155.0),
]


def generate_clean_hourly_panel(days: int = 24, seed: int = 101) -> pd.DataFrame:
    """Generate a clean multi-slice hourly KPI panel for controlled fault-injection testing."""
    rng = np.random.default_rng(seed)
    dates = pd.date_range("2026-11-01", periods=days, freq="D")
    rows = []

    for dt in dates:
        is_wknd = 1.12 if dt.day_of_week >= 5 else 0.96
        for hr in range(24):
            diurnal = 0.55 + 0.75 * np.exp(-0.5 * ((hr - 16.0) / 4.2) ** 2)
            for cat, tier, base_sess, base_v2c, base_c2p, base_price in BENCHMARK_SLICES:
                lam = max(15.0, base_sess * diurnal * is_wknd)
                sessions = int(rng.poisson(lam))
                vps = float(np.clip(rng.normal(1.68, 0.08), 1.1, 2.5))
                views = round(sessions * vps)

                v2c_p = float(np.clip(base_v2c * (1.05 if 11 <= hr <= 21 else 0.93), 0.04, 0.65))
                c2p_p = float(np.clip(base_c2p * (1.03 if dt.day_of_week >= 5 else 0.99), 0.05, 0.65))

                cart_sess = int(rng.binomial(sessions, v2c_p))
                purch_sess = int(rng.binomial(cart_sess, c2p_p)) if cart_sess > 0 else 0
                avg_price = float(np.clip(rng.normal(base_price, base_price * 0.04), 10.0, 3000.0))
                rev = float(purch_sess * avg_price)

                rows.append(
                    {
                        "event_date": dt.strftime("%Y-%m-%d"),
                        "event_hour": hr,
                        "category_l1": cat,
                        "price_tier": tier,
                        "sessions": sessions,
                        "views": views,
                        "carts": cart_sess,
                        "purchases": purch_sess,
                        "cart_sessions": cart_sess,
                        "purchase_sessions": purch_sess,
                        "total_revenue": rev,
                        "avg_price": avg_price,
                        "view_to_cart_rate": cart_sess / max(sessions, 1),
                        "cart_to_purchase_rate": purch_sess / max(cart_sess, 1),
                        "session_conversion_rate": purch_sess / max(sessions, 1),
                        "revenue_per_session": rev / max(sessions, 1),
                        "views_per_session": views / max(sessions, 1),
                        "duplicate_event_rate": float(rng.uniform(0.0, 0.008)),
                        "missing_category_rate": float(rng.uniform(0.01, 0.05)),
                    }
                )
    return pd.DataFrame(rows)


def inject_fault_scenario(
    panel_df: pd.DataFrame,
    scenario: str,
    onset_day: int = 20,
    onset_hour: int = 6,
) -> tuple[pd.DataFrame, str, str]:
    """Inject severe, subtle, or flash-sale stress scenarios into a clean hourly panel."""
    df = panel_df.copy()
    dates = sorted(df["event_date"].unique())
    onset_date = dates[min(onset_day, len(dates) - 1)]
    ts_all = pd.to_datetime(df["event_date"]) + pd.to_timedelta(df["event_hour"], unit="h")
    onset_ts = pd.to_datetime(onset_date) + pd.to_timedelta(onset_hour, unit="h")

    if scenario in ("funnel_checkout_drop", "funnel_checkout_drop_severe"):
        target_slice = ("electronics", "high")
        mask = (df["category_l1"] == target_slice[0]) & (df["price_tier"] == target_slice[1]) & (ts_all >= onset_ts)
        df.loc[mask, "purchase_sessions"] = np.floor(df.loc[mask, "purchase_sessions"] * 0.45).astype(int)
        df.loc[mask, "purchases"] = df.loc[mask, "purchase_sessions"]
        df.loc[mask, "total_revenue"] = df.loc[mask, "purchase_sessions"] * df.loc[mask, "avg_price"]

    elif scenario == "funnel_checkout_drift_subtle":
        # Harder -22% conversion degradation localized to a medium-volume slice
        target_slice = ("appliances", "high")
        mask = (df["category_l1"] == target_slice[0]) & (df["price_tier"] == target_slice[1]) & (ts_all >= onset_ts)
        df.loc[mask, "purchase_sessions"] = np.floor(df.loc[mask, "purchase_sessions"] * 0.72).astype(int)
        df.loc[mask, "purchases"] = df.loc[mask, "purchase_sessions"]
        df.loc[mask, "total_revenue"] = df.loc[mask, "purchase_sessions"] * df.loc[mask, "avg_price"]

    elif scenario == "telemetry_duplicate_views":
        target_slice = ("apparel", "mid")
        mask = (df["category_l1"] == target_slice[0]) & (df["price_tier"] == target_slice[1]) & (ts_all >= onset_ts)
        df.loc[mask, "sessions"] = np.ceil(df.loc[mask, "sessions"] * 1.45).astype(int)
        df.loc[mask, "views"] = np.ceil(df.loc[mask, "views"] * 2.25).astype(int)
        df.loc[mask, "duplicate_event_rate"] = 0.28

    elif scenario == "telemetry_missing_category":
        target_slice = ("appliances", "mid")
        mask = (df["category_l1"] == target_slice[0]) & (df["price_tier"] == target_slice[1]) & (ts_all >= onset_ts)
        df.loc[mask, "missing_category_rate"] = 0.45
        df.loc[mask, "purchase_sessions"] = np.floor(df.loc[mask, "purchase_sessions"] * 0.55).astype(int)
        df.loc[mask, "purchases"] = df.loc[mask, "purchase_sessions"]
        df.loc[mask, "total_revenue"] = df.loc[mask, "purchase_sessions"] * df.loc[mask, "avg_price"]

    elif scenario == "pricing_mix_shift":
        target_slice = ("computers", "luxury")
        mask = (df["category_l1"] == target_slice[0]) & (df["price_tier"] == target_slice[1]) & (ts_all >= onset_ts)
        df.loc[mask, "avg_price"] = df.loc[mask, "avg_price"] * 1.30
        df.loc[mask, "purchase_sessions"] = np.floor(df.loc[mask, "purchase_sessions"] * 0.48).astype(int)
        df.loc[mask, "purchases"] = df.loc[mask, "purchase_sessions"]
        df.loc[mask, "total_revenue"] = df.loc[mask, "purchase_sessions"] * df.loc[mask, "avg_price"]

    elif scenario == "flash_sale_surge":
        # Clean control stress test: +85% promo traffic and -12% promo pricing, conversion rate unchanged
        target_slice = ("none", "none")
        promo_win = (ts_all >= onset_ts) & (ts_all < onset_ts + pd.Timedelta(hours=36))
        df.loc[promo_win, "sessions"] = np.ceil(df.loc[promo_win, "sessions"] * 1.85).astype(int)
        df.loc[promo_win, "views"] = np.ceil(df.loc[promo_win, "views"] * 1.85).astype(int)
        df.loc[promo_win, "cart_sessions"] = np.ceil(df.loc[promo_win, "cart_sessions"] * 1.85).astype(int)
        df.loc[promo_win, "purchase_sessions"] = np.ceil(df.loc[promo_win, "purchase_sessions"] * 1.85).astype(int)
        df.loc[promo_win, "purchases"] = df.loc[promo_win, "purchase_sessions"]
        df.loc[promo_win, "avg_price"] = df.loc[promo_win, "avg_price"] * 0.88
        df.loc[promo_win, "total_revenue"] = df.loc[promo_win, "purchase_sessions"] * df.loc[promo_win, "avg_price"]

    else:
        raise ValueError(f"Unknown scenario: {scenario}")

    df["view_to_cart_rate"] = df["cart_sessions"] / np.maximum(df["sessions"], 1)
    df["cart_to_purchase_rate"] = df["purchase_sessions"] / np.maximum(df["cart_sessions"], 1)
    df["session_conversion_rate"] = df["purchase_sessions"] / np.maximum(df["sessions"], 1)
    df["revenue_per_session"] = df["total_revenue"] / np.maximum(df["sessions"], 1)
    df["views_per_session"] = df["views"] / np.maximum(df["sessions"], 1)

    return df, f"{target_slice[0]}|{target_slice[1]}", onset_ts.strftime("%Y-%m-%d %H:%M:%S")


def _naive_static_two_sigma(scored_df: pd.DataFrame) -> dict[str, str | None]:
    """Baseline 1: naive static 2-sigma point threshold (triggers on >=2 hours outside 2*z)."""
    mon = scored_df[scored_df["window_role"] == "monitoring"].copy()
    mon["timestamp_str"] = pd.to_datetime(mon["timestamp"]).dt.strftime("%Y-%m-%d %H:%M:%S")
    flagged: dict[str, str | None] = {}
    for sid, grp in mon.groupby("slice_id"):
        hits = grp[grp["session_conversion_rate_z"].abs() > 2.2].sort_values("timestamp_str")
        if len(hits) >= 2:
            flagged[str(sid)] = str(hits["timestamp_str"].iloc[1])
    return flagged


def _uncalibrated_cusum(scored_df: pd.DataFrame) -> dict[str, str | None]:
    """Baseline 2: sequential CUSUM (h=4.0) without BH-FDR multiple-testing control."""
    mon = scored_df[scored_df["window_role"] == "monitoring"].copy()
    mon["timestamp_str"] = pd.to_datetime(mon["timestamp"]).dt.strftime("%Y-%m-%d %H:%M:%S")
    flagged: dict[str, str | None] = {}
    for sid, grp in mon.sort_values("timestamp_str").groupby("slice_id"):
        res = detect_two_sided_cusum(
            grp["session_conversion_rate_z"].to_numpy(dtype=float),
            grp["timestamp_str"].tolist(),
            k=0.5,
            h=4.0,
        )
        if res["triggered"]:
            flagged[str(sid)] = res["detect_timestamp"]  # type: ignore[assignment]
    return flagged


def run_fault_benchmark(
    seeds: tuple[int, ...] = (101, 202, 303),
    artifacts_dir: Path = ARTIFACTS_DIR,
) -> dict[str, object]:
    """Evaluate Naive vs Uncalibrated CUSUM vs Conformal+CUSUM+BH-FDR across hard faults & flash sales."""
    scenarios = [
        "funnel_checkout_drop_severe",
        "funnel_checkout_drift_subtle",
        "telemetry_duplicate_views",
        "telemetry_missing_category",
        "pricing_mix_shift",
    ]

    detectors = {
        "naive_static_2sigma": {"tp": 0, "fp": 0, "fn": 0, "null_fp": 0, "delays": []},
        "uncalibrated_cusum": {"tp": 0, "fp": 0, "fn": 0, "null_fp": 0, "delays": []},
        "conformal_cusum_bh_fdr": {"tp": 0, "fp": 0, "fn": 0, "null_fp": 0, "delays": []},
    }
    rc_correct = 0
    rc_total = 0
    null_slice_weeks = 0.0
    scenario_records = []

    # 1. Clean + Flash-Sale stress control runs (measure False-Alarm Rate under real promo spikes)
    for idx, seed in enumerate(seeds):
        clean_df = generate_clean_hourly_panel(days=24, seed=seed)
        if idx % 2 == 1:
            clean_df, _, _ = inject_fault_scenario(clean_df, "flash_sale_surge", onset_day=20, onset_hour=8)
        scored_df = train_and_score_baselines(clean_df, train_days=14, cal_days=5)["scored_df"]

        mon_days = max(1, clean_df["event_date"].nunique() - 19)
        null_slice_weeks += len(BENCHMARK_SLICES) * (mon_days / 7.0)

        f_naive = _naive_static_two_sigma(scored_df)
        f_unc = _uncalibrated_cusum(scored_df)
        f_fdr = {r.slice_id: r.cusum_detect_timestamp for r in screen_slices_with_fdr(scored_df) if r.fdr_significant}

        detectors["naive_static_2sigma"]["null_fp"] += len(f_naive)
        detectors["uncalibrated_cusum"]["null_fp"] += len(f_unc)
        detectors["conformal_cusum_bh_fdr"]["null_fp"] += len(f_fdr)

    # 2. Fault-injection stress runs (severe + subtle drift)
    for seed in seeds:
        base_df = generate_clean_hourly_panel(days=24, seed=seed + 50)
        for idx, scen in enumerate(scenarios):
            faulted_df, target_slice, onset_str = inject_fault_scenario(
                base_df, scen, onset_day=20, onset_hour=4 + idx * 2
            )
            scored_df = train_and_score_baselines(faulted_df, train_days=14, cal_days=5)["scored_df"]
            cp_res = screen_slices_with_fdr(scored_df)
            cards = build_ranked_incident_cards(scored_df, cp_res)

            hits_by_det = {
                "naive_static_2sigma": _naive_static_two_sigma(scored_df),
                "uncalibrated_cusum": _uncalibrated_cusum(scored_df),
                "conformal_cusum_bh_fdr": {
                    r.slice_id: r.cusum_detect_timestamp for r in cp_res if r.fdr_significant
                },
            }

            for dname, flagged_map in hits_by_det.items():
                st = detectors[dname]
                if target_slice in flagged_map:
                    st["tp"] += 1
                    det_ts = flagged_map[target_slice]
                    if det_ts:
                        delay = max(0.0, (pd.Timestamp(det_ts) - pd.Timestamp(onset_str)).total_seconds() / 3600.0)
                        st["delays"].append(delay)
                else:
                    st["fn"] += 1
                st["fp"] += len(set(flagged_map.keys()) - {target_slice})

            fdr_hits = hits_by_det["conformal_cusum_bh_fdr"]
            matched_class = None
            mttd_hr = None
            if target_slice in fdr_hits:
                rc_total += 1
                if fdr_hits[target_slice]:
                    mttd_hr = round(
                        max(0.0, (pd.Timestamp(fdr_hits[target_slice]) - pd.Timestamp(onset_str)).total_seconds() / 3600.0),
                        2,
                    )
                matching_cards = [c for c in cards if target_slice in c.affected_slices]
                if matching_cards:
                    matched_class = matching_cards[0].classification
                    expected_cls = "funnel_checkout_drop" if "funnel_checkout" in scen else scen
                    if matched_class == expected_cls:
                        rc_correct += 1

            scenario_records.append(
                {
                    "seed": seed,
                    "scenario": scen,
                    "target_slice": target_slice,
                    "detected": target_slice in fdr_hits,
                    "false_positive_slices": len(set(fdr_hits.keys()) - {target_slice}),
                    "mttd_hours": mttd_hr,
                    "predicted_classification": matched_class,
                }
            )

    comparison = {}
    for dname, st in detectors.items():
        tp = int(st["tp"])
        fp = int(st["fp"]) + int(st["null_fp"])
        fn = int(st["fn"])
        prec = tp / max(tp + fp, 1)
        rec = tp / max(tp + fn, 1)
        f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        far_wk = int(st["null_fp"]) / max(null_slice_weeks, 1e-6)
        mttd = float(np.mean(st["delays"])) if st["delays"] else 0.0
        comparison[dname] = {
            "precision": round(prec, 4),
            "recall": round(rec, 4),
            "f1_score": round(f1, 4),
            "false_alarm_rate_per_slice_week": round(far_wk, 4),
            "mean_time_to_detection_hours": round(mttd, 2),
            "true_positives": tp,
            "false_positives": fp,
            "false_negatives": fn,
        }

    main_metrics = dict(comparison["conformal_cusum_bh_fdr"])
    main_metrics["root_cause_accuracy"] = round(rc_correct / max(rc_total, 1), 4)

    report = {
        "generated_at": datetime.now(UTC).isoformat(),
        "trials_per_scenario": len(seeds),
        "total_injected_incidents": len(seeds) * len(scenarios),
        "metrics": main_metrics,
        "detector_comparison": comparison,
        "scenarios": scenario_records,
    }

    artifacts_dir.mkdir(parents=True, exist_ok=True)
    (artifacts_dir / "fault_benchmark.json").write_text(json.dumps(report, indent=2))
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Run hard fault-injection & flash-sale comparative benchmark.")
    parser.add_argument("--ci-check", action="store_true", help="Enforce regression thresholds vs naive baselines.")
    args = parser.parse_args()

    report = run_fault_benchmark()
    print(json.dumps(report["detector_comparison"], indent=2))

    if args.ci_check:
        m = report["metrics"]
        naive = report["detector_comparison"]["naive_static_2sigma"]
        assert m["precision"] >= 0.80, f"Precision below 0.80: {m['precision']}"
        assert m["recall"] >= 0.75, f"Recall below 0.75: {m['recall']}"
        assert m["false_alarm_rate_per_slice_week"] <= 0.20, (
            f"FAR/week above 0.20: {m['false_alarm_rate_per_slice_week']}"
        )
        assert m["precision"] > naive["precision"], "BH-FDR detector must beat naive baseline precision"
        assert m["false_alarm_rate_per_slice_week"] < naive["false_alarm_rate_per_slice_week"] * 0.25
        print("CI hard fault-injection benchmark check PASSED.")


if __name__ == "__main__":
    main()
