"""Realistic REES46-schema multi-category eCommerce clickstream generator & dataset helper.

Generates multi-million-row daily clickstream CSVs with:
- Exact REES46 columns: event_time, event_type, product_id, category_id, category_code,
  brand, price, user_id, user_session
- Power-law category/brand skew (for Spark salting & broadcast join benchmarks)
- Diurnal + weekday/weekend traffic seasonality and realistic view->cart->purchase funnels
- Optional realistic live incidents in the final window for end-to-end triage demos
"""

from __future__ import annotations

import argparse
import csv
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

from spark_jobs.config import CATALOG_PATH, RAW_DIR

CATEGORIES = [
    ("electronics.smartphone", 2053013555631882655, 0.34, 480.0, 260.0, 0.16, 0.28),
    ("appliances.kitchen", 2053013553559896355, 0.18, 220.0, 140.0, 0.14, 0.25),
    ("apparel.shoes", 2053013563810775923, 0.15, 95.0, 45.0, 0.19, 0.31),
    ("computers.notebook", 2053013558920217191, 0.12, 860.0, 320.0, 0.11, 0.22),
    ("furniture.living_room", 2053013554415534427, 0.09, 340.0, 190.0, 0.10, 0.20),
    ("electronics.audio.headphone", 2053013554658804075, 0.07, 135.0, 85.0, 0.18, 0.30),
    ("auto.accessories", 2053013563173241677, 0.05, 65.0, 38.0, 0.15, 0.27),
]

BRANDS_BY_CAT = {
    "electronics.smartphone": ["apple", "samsung", "xiaomi", "huawei", "google", "oneplus"],
    "appliances.kitchen": ["lg", "bosch", "samsung", "philips", "dyson", "tefal"],
    "apparel.shoes": ["nike", "adidas", "puma", "reebok", "newbalance", "asics"],
    "computers.notebook": ["apple", "lenovo", "asus", "hp", "dell", "acer"],
    "furniture.living_room": ["ikea", "ashley", "wayfair", "westelm", "kuka"],
    "electronics.audio.headphone": ["sony", "apple", "bose", "jbl", "sennheiser"],
    "auto.accessories": ["michelin", "bosch", "garmin", "pioneer", "thule"],
}


def build_product_catalog(seed: int = 42, n_products: int = 4000) -> pd.DataFrame:
    """Create a realistic skewed product catalog matching REES46 categories and brands."""
    rng = np.random.default_rng(seed)
    cat_probs = np.array([c[2] for c in CATEGORIES])
    cat_probs = cat_probs / cat_probs.sum()

    rows = []
    for i in range(n_products):
        cat_idx = int(rng.choice(len(CATEGORIES), p=cat_probs))
        cat_code, cat_id, _, mean_price, std_price, _, _ = CATEGORIES[cat_idx]
        brands = BRANDS_BY_CAT[cat_code]
        # Skewed brand weights inside each category
        bw = np.array([1.0 / (k + 1) ** 1.15 for k in range(len(brands))])
        bw /= bw.sum()
        brand = str(rng.choice(brands, p=bw))
        price = float(np.clip(rng.normal(mean_price, std_price), 12.0, 2600.0))
        rows.append(
            {
                "product_id": 1000000 + i,
                "category_id": cat_id,
                "category_code": cat_code,
                "brand": brand,
                "base_price": round(price, 2),
                "margin_pct": round(float(rng.uniform(0.18, 0.44)), 3),
            }
        )
    return pd.DataFrame(rows)


def generate_rees46_clickstream(
    output_dir: Path = RAW_DIR,
    catalog_path: Path = CATALOG_PATH,
    total_rows: int = 1_200_000,
    days: int = 28,
    start_date: str = "2026-11-01",
    seed: int = 42,
    with_live_incidents: bool = True,
) -> dict[str, object]:
    """Generate daily partitioned raw REES46-schema CSVs and product catalog."""
    output_dir.mkdir(parents=True, exist_ok=True)
    catalog_path.parent.mkdir(parents=True, exist_ok=True)

    # Clear existing raw csvs to keep deterministic row counts
    for existing in output_dir.glob("events_*.csv"):
        existing.unlink()

    catalog = build_product_catalog(seed=seed)
    catalog.to_csv(catalog_path, index=False)

    rng = np.random.default_rng(seed)
    start_dt = datetime.fromisoformat(start_date).replace(tzinfo=UTC)

    # Pre-index catalog arrays by category for fast vectorized session generation
    cat_names = [c[0] for c in CATEGORIES]
    cat_weights = np.array([c[2] for c in CATEGORIES])
    cat_weights /= cat_weights.sum()
    cat_v2c = {c[0]: c[5] for c in CATEGORIES}
    cat_c2p = {c[0]: c[6] for c in CATEGORIES}

    cat_products = {}
    for cat_code in cat_names:
        sub = catalog[catalog["category_code"] == cat_code]
        n = len(sub)
        # Power-law product popularity skew
        pw = np.array([1.0 / (k + 1) ** 0.85 for k in range(n)])
        pw /= pw.sum()
        cat_products[cat_code] = (
            sub["product_id"].to_numpy(),
            sub["category_id"].to_numpy(),
            sub["brand"].to_numpy(),
            sub["base_price"].to_numpy(),
            pw,
        )

    # Estimate number of sessions needed for total_rows (~2.05 events per session)
    events_per_day_target = total_rows // days
    # Hourly diurnal profile (24h)
    hours = np.arange(24)
    diurnal = 0.45 + 0.85 * np.exp(-0.5 * ((hours - 16.0) / 4.2) ** 2)
    diurnal /= diurnal.sum()

    actual_rows = 0
    session_counter = 10_000_000

    for day_idx in range(days):
        cur_day = start_dt + timedelta(days=day_idx)
        is_weekend = cur_day.weekday() >= 5
        day_scale = 1.14 if is_weekend else 0.95
        day_target = int(events_per_day_target * day_scale)
        day_file = output_dir / f"events_{cur_day.strftime('%Y-%m-%d')}.csv"

        # Generate hourly batches cleanly in numpy/pandas
        chunks: list[pd.DataFrame] = []
        for hour in range(24):
            hour_events_target = max(200, int(day_target * diurnal[hour]))
            n_sessions = max(80, int(hour_events_target / 1.95))

            cat_choices = rng.choice(len(cat_names), size=n_sessions, p=cat_weights)
            session_ids = np.arange(session_counter, session_counter + n_sessions)
            session_counter += n_sessions
            user_ids = rng.integers(500_000_000, 560_000_000, size=n_sessions)
            # 1 or 2 views per session (plus cart + purchase events)
            n_views = rng.choice([1, 2, 3], size=n_sessions, p=[0.46, 0.39, 0.15])

            for c_idx, cat_code in enumerate(cat_names):
                mask = cat_choices == c_idx
                cnt = int(mask.sum())
                if cnt == 0:
                    continue

                pids, cids, brands, prices, pw = cat_products[cat_code]
                chosen_pos = rng.choice(len(pids), size=cnt, p=pw)
                sess_sub = session_ids[mask]
                usr_sub = user_ids[mask]
                views_sub = n_views[mask]

                p_id = pids[chosen_pos]
                c_id = cids[chosen_pos]
                br = brands[chosen_pos]
                pr = prices[chosen_pos]

                # Baseline funnel rates with mild diurnal + weekend modulation
                v2c_prob = cat_v2c[cat_code] * (1.06 if 11 <= hour <= 21 else 0.92)
                c2p_prob = cat_c2p[cat_code] * (1.04 if is_weekend else 0.99)

                # Live Incident 1 (Days 25-27): Checkout drop localized to electronics.smartphone (high/luxury price)
                if with_live_incidents and day_idx >= days - 3 and cat_code == "electronics.smartphone":
                    high_mask = pr >= 200.0
                    c2p_vec = np.where(high_mask, c2p_prob * 0.42, c2p_prob)
                else:
                    c2p_vec = np.full(cnt, c2p_prob)

                # Live Incident 2 (Day 24 hours 10-18): Telemetry duplicate-view bug on apparel.shoes
                dup_views = (
                    with_live_incidents
                    and day_idx == days - 4
                    and 10 <= hour <= 18
                    and cat_code == "apparel.shoes"
                )

                # Expand views
                rep_idx = np.repeat(np.arange(cnt), views_sub)
                v_len = len(rep_idx)
                base_sec = rng.integers(0, 3400, size=cnt)
                v_offsets = base_sec[rep_idx] + rng.integers(0, 120, size=v_len)

                v_times = np.array(
                    [cur_day + timedelta(hours=hour, seconds=int(s)) for s in v_offsets],
                    dtype=object,
                )
                v_df = pd.DataFrame(
                    {
                        "event_time": [t.strftime("%Y-%m-%d %H:%M:%S UTC") for t in v_times],
                        "event_type": "view",
                        "product_id": p_id[rep_idx],
                        "category_id": c_id[rep_idx],
                        "category_code": cat_code,
                        "brand": br[rep_idx],
                        "price": pr[rep_idx],
                        "user_id": usr_sub[rep_idx],
                        "user_session": [f"sess-{sid}" for sid in sess_sub[rep_idx]],
                    }
                )
                # Inject baseline ~4% missing category_code noise
                miss_cat = rng.random(v_len) < 0.04
                if miss_cat.any():
                    v_df.loc[miss_cat, "category_code"] = ""
                chunks.append(v_df)

                if dup_views:
                    # Replay bug: 70% exact duplicate rows + 30% orphan-session duplicates inflating denominator
                    dup_exact = v_df.sample(frac=0.70, random_state=seed + day_idx + hour)
                    dup_orphan = v_df.sample(frac=0.30, random_state=seed + day_idx + hour + 100).copy()
                    dup_orphan["user_session"] = dup_orphan["user_session"] + "-replay"
                    chunks.append(dup_exact)
                    chunks.append(dup_orphan)

                # Cart events
                has_cart = rng.random(cnt) < v2c_prob
                if has_cart.any():
                    c_idx_sub = np.where(has_cart)[0]
                    c_offsets = base_sec[c_idx_sub] + rng.integers(30, 300, size=len(c_idx_sub))
                    c_times = [
                        (cur_day + timedelta(hours=hour, seconds=int(min(s, 3595)))).strftime("%Y-%m-%d %H:%M:%S UTC")
                        for s in c_offsets
                    ]
                    c_df = pd.DataFrame(
                        {
                            "event_time": c_times,
                            "event_type": "cart",
                            "product_id": p_id[c_idx_sub],
                            "category_id": c_id[c_idx_sub],
                            "category_code": cat_code,
                            "brand": br[c_idx_sub],
                            "price": pr[c_idx_sub],
                            "user_id": usr_sub[c_idx_sub],
                            "user_session": [f"sess-{sid}" for sid in sess_sub[c_idx_sub]],
                        }
                    )
                    chunks.append(c_df)

                    # Purchase events
                    has_purch = rng.random(len(c_idx_sub)) < c2p_vec[c_idx_sub]
                    if has_purch.any():
                        p_idx_sub = c_idx_sub[has_purch]
                        p_offsets = base_sec[p_idx_sub] + rng.integers(90, 500, size=len(p_idx_sub))
                        p_times = [
                            (cur_day + timedelta(hours=hour, seconds=int(min(s, 3598)))).strftime(
                                "%Y-%m-%d %H:%M:%S UTC"
                            )
                            for s in p_offsets
                        ]
                        p_df = pd.DataFrame(
                            {
                                "event_time": p_times,
                                "event_type": "purchase",
                                "product_id": p_id[p_idx_sub],
                                "category_id": c_id[p_idx_sub],
                                "category_code": cat_code,
                                "brand": br[p_idx_sub],
                                "price": pr[p_idx_sub],
                                "user_id": usr_sub[p_idx_sub],
                                "user_session": [f"sess-{sid}" for sid in sess_sub[p_idx_sub]],
                            }
                        )
                        chunks.append(p_df)

        day_df = pd.concat(chunks, ignore_index=True)
        day_df.to_csv(day_file, index=False, quoting=csv.QUOTE_MINIMAL)
        actual_rows += len(day_df)

    return {
        "raw_dir": str(output_dir),
        "catalog_path": str(catalog_path),
        "days": days,
        "actual_rows": actual_rows,
        "with_live_incidents": with_live_incidents,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate REES46-schema clickstream dataset.")
    parser.add_argument("--rows", type=int, default=1_200_000, help="Target total clickstream events")
    parser.add_argument("--days", type=int, default=28, help="Number of daily CSV partitions")
    parser.add_argument("--seed", type=int, default=42, help="Random seed")
    parser.add_argument("--clean-only", action="store_true", help="Disable live demo incidents")
    args = parser.parse_args()

    summary = generate_rees46_clickstream(
        total_rows=args.rows,
        days=args.days,
        seed=args.seed,
        with_live_incidents=not args.clean_only,
    )
    print(summary)


if __name__ == "__main__":
    main()
