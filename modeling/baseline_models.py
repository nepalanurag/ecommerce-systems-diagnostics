"""Walk-forward baseline models (Regularized GLM vs LightGBM) with split-conformal intervals."""

from __future__ import annotations

import ctypes
import glob
from dataclasses import asdict, dataclass

import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import PoissonRegressor, Ridge
from sklearn.metrics import mean_absolute_error, root_mean_squared_error
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler


def _preload_mac_libomp() -> None:
    for candidate in sorted(glob.glob("/opt/homebrew/Cellar/libomp/*/lib/libomp.dylib")):
        try:
            ctypes.CDLL(candidate)
            return
        except OSError:
            continue


try:
    import lightgbm as lgb  # type: ignore
except (ImportError, OSError):
    _preload_mac_libomp()
    try:
        import lightgbm as lgb  # type: ignore
    except (ImportError, OSError):
        lgb = None


@dataclass
class ModelBenchmarkMetric:
    """Walk-forward evaluation metrics for one model and target KPI."""

    target: str
    model_name: str
    rmse: float
    mae: float
    conformal_coverage_90: float
    mean_interval_width: float


def prepare_hourly_features(df: pd.DataFrame) -> pd.DataFrame:
    """Create strictly causal time, cyclical, categorical, and lagged slice features."""
    out = df.copy()
    out["event_date"] = pd.to_datetime(out["event_date"])
    out["timestamp"] = out["event_date"] + pd.to_timedelta(out["event_hour"], unit="h")
    out = out.sort_values(["category_l1", "price_tier", "timestamp"]).reset_index(drop=True)

    out["slice_id"] = out["category_l1"].astype(str) + "|" + out["price_tier"].astype(str)
    out["dow"] = out["event_date"].dt.day_of_week
    out["is_weekend"] = (out["dow"] >= 5).astype(float)
    out["hour_sin"] = np.sin(2.0 * np.pi * out["event_hour"] / 24.0)
    out["hour_cos"] = np.cos(2.0 * np.pi * out["event_hour"] / 24.0)
    out["dow_sin"] = np.sin(2.0 * np.pi * out["dow"] / 7.0)
    out["dow_cos"] = np.cos(2.0 * np.pi * out["dow"] / 7.0)

    # Strictly causal 24h lag & 72h rolling mean within each (category_l1, price_tier) slice
    grp = out.groupby("slice_id", sort=False)
    for col in ("session_conversion_rate", "revenue_per_session", "sessions"):
        lag24 = grp[col].shift(24)
        roll72 = grp[col].transform(lambda s: s.shift(1).rolling(72, min_periods=6).mean())
        slice_mean = grp[col].transform(lambda s: s.shift(1).expanding().mean())
        out[f"{col}_lag24"] = lag24.fillna(slice_mean).fillna(0.0)
        out[f"{col}_roll72"] = roll72.fillna(slice_mean).fillna(0.0)

    return out


FEATURE_NUM_COLS = [
    "hour_sin",
    "hour_cos",
    "dow_sin",
    "dow_cos",
    "is_weekend",
    "sessions_lag24",
    "sessions_roll72",
    "session_conversion_rate_lag24",
    "session_conversion_rate_roll72",
    "revenue_per_session_lag24",
    "revenue_per_session_roll72",
]
FEATURE_CAT_COLS = ["category_l1", "price_tier"]


def _build_glm_pipeline(target: str) -> Pipeline:
    pre = ColumnTransformer(
        transformers=[
            ("num", StandardScaler(), FEATURE_NUM_COLS),
            ("cat", OneHotEncoder(handle_unknown="ignore"), FEATURE_CAT_COLS),
        ]
    )
    if target == "revenue_per_session":
        reg = PoissonRegressor(alpha=1.0, max_iter=500)
    else:
        reg = Ridge(alpha=5.0)
    return Pipeline([("pre", pre), ("reg", reg)])


def _build_lgbm_pipeline(random_state: int = 42) -> Pipeline:
    pre = ColumnTransformer(
        transformers=[
            ("num", "passthrough", FEATURE_NUM_COLS),
            ("cat", OneHotEncoder(handle_unknown="ignore", sparse_output=False), FEATURE_CAT_COLS),
        ]
    )
    if lgb is not None:
        reg = lgb.LGBMRegressor(
            n_estimators=140,
            learning_rate=0.05,
            num_leaves=24,
            min_child_samples=20,
            subsample_for_bin=20000,
            random_state=random_state,
            verbosity=-1,
            n_jobs=2,
        )
    else:
        reg = HistGradientBoostingRegressor(
            max_iter=140,
            learning_rate=0.05,
            max_leaf_nodes=24,
            min_samples_leaf=20,
            random_state=random_state,
        )
    return Pipeline([("pre", pre), ("reg", reg)])


def _fit_conformal_scales(
    cal_df: pd.DataFrame,
    y_true: np.ndarray,
    y_pred: np.ndarray,
    alpha: float = 0.10,
) -> tuple[dict[str, float], float, dict[str, float], float, dict[str, float]]:
    """Compute per-slice split-conformal half-widths (90% default), residual std, and bias."""
    abs_err = np.abs(y_true - y_pred)
    signed_err = y_true - y_pred

    global_q = float(np.quantile(abs_err, min(0.99, 1.0 - alpha)))
    global_std = float(max(np.std(signed_err), 1e-4))

    slice_q: dict[str, float] = {}
    slice_std: dict[str, float] = {}
    slice_bias: dict[str, float] = {}
    tmp = pd.DataFrame({"slice_id": cal_df["slice_id"].values, "abs_err": abs_err, "err": signed_err})
    for sid, grp in tmp.groupby("slice_id"):
        if len(grp) >= 24:
            q_val = float(np.quantile(grp["abs_err"].to_numpy(), min(0.99, 1.0 - alpha)))
            bias_val = float(np.mean(grp["err"].to_numpy()))
            s_val = float(max(np.std(grp["err"].to_numpy() - bias_val), 1e-4))
        else:
            q_val = global_q
            bias_val = 0.0
            s_val = global_std
        slice_q[str(sid)] = q_val
        slice_std[str(sid)] = s_val
        slice_bias[str(sid)] = bias_val

    return slice_q, global_q, slice_std, global_std, slice_bias


def _walk_forward_cv_rmse(
    train_df: pd.DataFrame,
    X_cols: list[str],
    target: str,
    pipeline_factory,
    n_folds: int = 3,
) -> float | None:
    """Compute expanding-window temporal walk-forward RMSE inside the training window."""
    dates = np.sort(train_df["event_date"].unique())
    if len(dates) < 6:
        return None
    fold_rmses: list[float] = []
    step = max(1, len(dates) // (n_folds + 1))
    for k in range(1, n_folds + 1):
        split_idx = min(len(dates) - 2, k * step)
        if split_idx < 2:
            continue
        cutoff = dates[split_idx - 1]
        next_cutoff = dates[min(len(dates) - 1, split_idx + step - 1)]
        tr = train_df[train_df["event_date"] <= cutoff]
        va = train_df[(train_df["event_date"] > cutoff) & (train_df["event_date"] <= next_cutoff)]
        if len(tr) < 10 or len(va) < 5:
            continue
        model = pipeline_factory()
        y_tr = np.clip(tr[target].to_numpy(), 0.0, None)
        model.fit(tr[X_cols], y_tr)
        pred = np.clip(model.predict(va[X_cols]), 0.0, None)
        fold_rmses.append(float(root_mean_squared_error(va[target], pred)))
    return float(np.mean(fold_rmses)) if fold_rmses else None


def train_and_score_baselines(
    hourly_df: pd.DataFrame,
    train_days: int = 14,
    cal_days: int = 5,
    alpha: float = 0.10,
) -> dict[str, object]:
    """Run walk-forward comparison (GLM vs LightGBM) and score monitoring window with conformal intervals."""
    feat_df = prepare_hourly_features(hourly_df)
    unique_dates = np.sort(feat_df["event_date"].unique())
    if len(unique_dates) < train_days + cal_days + 2:
        # Adapt proportionally for smaller test datasets
        n_d = len(unique_dates)
        train_days = max(3, int(n_d * 0.5))
        cal_days = max(2, int(n_d * 0.2))

    train_end = unique_dates[train_days - 1]
    cal_end = unique_dates[train_days + cal_days - 1]

    train_mask = feat_df["event_date"] <= train_end
    cal_mask = (feat_df["event_date"] > train_end) & (feat_df["event_date"] <= cal_end)
    mon_mask = feat_df["event_date"] > cal_end

    train_df = feat_df[train_mask].copy()
    cal_df = feat_df[cal_mask].copy()
    mon_df = feat_df[mon_mask].copy()

    X_cols = FEATURE_NUM_COLS + FEATURE_CAT_COLS
    benchmarks: list[dict[str, object]] = []
    scored_parts: dict[str, pd.DataFrame] = {}

    for target in ("session_conversion_rate", "revenue_per_session"):
        factories = {
            "regularized_glm": lambda t=target: _build_glm_pipeline(t),
            "lightgbm": _build_lgbm_pipeline,
        }
        best_name = None
        best_rmse = float("inf")
        best_preds_all = None
        best_q = None
        best_global_q = 0.0
        best_std = None
        best_global_std = 1e-4
        best_bias: dict[str, float] = {}

        for name, factory in factories.items():
            wf_rmse = _walk_forward_cv_rmse(train_df, X_cols, target, factory)
            pipe = factory()
            y_train = np.clip(train_df[target].to_numpy(), 0.0, None)
            pipe.fit(train_df[X_cols], y_train)
            cal_pred = np.clip(pipe.predict(cal_df[X_cols]), 0.0, None)
            slice_q, global_q, slice_std, global_std, slice_bias = _fit_conformal_scales(
                cal_df, cal_df[target].to_numpy(), cal_pred, alpha=alpha
            )

            cal_rmse = float(root_mean_squared_error(cal_df[target], cal_pred))
            cal_mae = float(mean_absolute_error(cal_df[target], cal_pred))

            # Conformal coverage check on calibration holdout tail (second half of cal)
            half = max(1, len(cal_df) // 2)
            tail_df = cal_df.iloc[half:]
            tail_pred = cal_pred[half:]
            tail_q = np.array([slice_q.get(s, global_q) for s in tail_df["slice_id"]])
            cov = float(np.mean(np.abs(tail_df[target].to_numpy() - tail_pred) <= tail_q))
            width = float(np.mean(2.0 * tail_q))

            metric = ModelBenchmarkMetric(
                target=target,
                model_name=name,
                rmse=round(wf_rmse if wf_rmse is not None else cal_rmse, 6),
                mae=round(cal_mae, 6),
                conformal_coverage_90=round(cov, 4),
                mean_interval_width=round(width, 6),
            )
            benchmarks.append(asdict(metric))

            select_score = wf_rmse if wf_rmse is not None else cal_rmse
            if select_score < best_rmse:
                best_rmse = select_score
                best_name = name
                # Score full timeline (cal + mon) for continuous residual & changepoint monitoring
                eval_df = feat_df[feat_df["event_date"] > train_end].copy()
                eval_pred = np.clip(pipe.predict(eval_df[X_cols]), 0.0, None)
                best_preds_all = (eval_df, eval_pred)
                best_q = slice_q
                best_global_q = global_q
                best_std = slice_std
                best_global_std = global_std
                best_bias = slice_bias

        eval_df, eval_pred = best_preds_all
        q_vec = np.array([best_q.get(s, best_global_q) for s in eval_df["slice_id"]])
        std_vec = np.array([best_std.get(s, best_global_std) for s in eval_df["slice_id"]])
        bias_vec = np.array([best_bias.get(s, 0.0) for s in eval_df["slice_id"]])
        resid = eval_df[target].to_numpy() - eval_pred
        z_score = (resid - bias_vec) / np.maximum(std_vec, 1e-4)

        part = pd.DataFrame(
            {
                "timestamp": eval_df["timestamp"].values,
                "event_date": eval_df["event_date"].dt.strftime("%Y-%m-%d").values,
                "event_hour": eval_df["event_hour"].values,
                "category_l1": eval_df["category_l1"].values,
                "price_tier": eval_df["price_tier"].values,
                "slice_id": eval_df["slice_id"].values,
                "window_role": np.where(eval_df["event_date"] <= cal_end, "calibration", "monitoring"),
                f"{target}_actual": eval_df[target].to_numpy(),
                f"{target}_pred": eval_pred,
                f"{target}_lower_90": np.maximum(0.0, eval_pred - q_vec),
                f"{target}_upper_90": eval_pred + q_vec,
                f"{target}_residual": resid,
                f"{target}_z": z_score,
                f"{target}_model": best_name,
            }
        )
        scored_parts[target] = part

    # Merge the two target scorecards on timestamp + slice
    conv_df = scored_parts["session_conversion_rate"]
    rps_df = scored_parts["revenue_per_session"].drop(
        columns=["event_date", "event_hour", "category_l1", "price_tier", "window_role"]
    )
    merged = conv_df.merge(rps_df, on=["timestamp", "slice_id"], how="inner")

    # Bring raw volume & funnel rates alongside predictions for attribution
    extra_cols = [
        "timestamp",
        "slice_id",
        "sessions",
        "views",
        "carts",
        "purchases",
        "cart_sessions",
        "purchase_sessions",
        "total_revenue",
        "avg_price",
        "view_to_cart_rate",
        "cart_to_purchase_rate",
        "views_per_session",
        "duplicate_event_rate",
        "missing_category_rate",
    ]
    eval_raw = feat_df[feat_df["event_date"] > train_end][extra_cols]
    merged = merged.merge(eval_raw, on=["timestamp", "slice_id"], how="left")

    # Compute simple drift metric (calibration vs monitoring standardized residual shift)
    cal_z = merged.loc[merged["window_role"] == "calibration", "session_conversion_rate_z"]
    mon_z = merged.loc[merged["window_role"] == "monitoring", "session_conversion_rate_z"]
    drift_summary = {
        "train_end_date": str(pd.Timestamp(train_end).date()),
        "calibration_end_date": str(pd.Timestamp(cal_end).date()),
        "monitoring_rows": len(mon_df),
        "calibration_z_mean": round(float(cal_z.mean()) if len(cal_z) else 0.0, 4),
        "monitoring_z_mean": round(float(mon_z.mean()) if len(mon_z) else 0.0, 4),
        "monitoring_z_std": round(float(mon_z.std()) if len(mon_z) else 1.0, 4),
    }

    return {
        "benchmarks": benchmarks,
        "scored_df": merged.sort_values(["timestamp", "slice_id"]).reset_index(drop=True),
        "drift_summary": drift_summary,
    }
