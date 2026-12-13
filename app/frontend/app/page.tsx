"use client";

import React, { useEffect, useMemo, useState } from "react";

interface IncidentWaterfall {
  expected_revenue_usd: number;
  actual_revenue_usd: number;
  total_delta_usd: number;
  volume_shift_usd: number;
  view_to_cart_shift_usd: number;
  cart_to_purchase_shift_usd: number;
  aov_shift_usd: number;
}

interface IncidentCard {
  incident_id: string;
  classification: string;
  is_data_bug: boolean;
  severity: string;
  title: string;
  affected_slices: string[];
  onset_timestamp: string;
  detected_timestamp: string;
  min_fdr_q_value: number;
  max_cusum_stat: number;
  revenue_at_risk_usd: number;
  waterfall: IncidentWaterfall;
  telemetry_signals: Record<string, number>;
  recommended_action: string;
}

interface SliceRow {
  slice_id: string;
  category_l1: string;
  price_tier: string;
  cusum_triggered: boolean;
  cusum_direction: string;
  cusum_onset_timestamp: string | null;
  cusum_detect_timestamp: string | null;
  cusum_max_stat: number;
  pelt_changepoints: string[];
  stouffer_z: number;
  p_value: number;
  fdr_q_value: number;
  fdr_significant: boolean;
}

interface BrandSliceRow {
  brand_slice_id: string;
  category_l1: string;
  brand_clean: string;
  price_tier: string;
  mean_daily_sessions: number;
  baseline_conv_rate: number;
  monitoring_conv_rate: number;
  cusum_triggered: boolean;
  cusum_max_stat: number;
  onset_date: string | null;
  stouffer_z: number;
  fdr_q_value: number;
  fdr_significant: boolean;
}

interface TelemetryHourRow {
  event_date: string;
  event_hour: number;
  total_events: number;
  duplicate_event_rate: number;
  null_category_rate: number;
  invalid_price_rate: number;
  contract_passed: boolean;
  flags: string[];
}

interface LakehouseData {
  ingestion_dlq?: {
    total_records?: number;
    valid_records?: number;
    dlq_records?: number;
    dlq_rate?: number;
    nosql_total_documents?: number;
    error_breakdown?: Record<string, number>;
  };
  observability?: {
    freshness_ok?: boolean;
    total_partition_days?: number;
    latest_partition_date?: string;
    latest_order_fail_rate?: number;
    latest_order_latency_ms?: number;
  };
  query_tuning?: {
    queries?: Array<{
      id: string;
      title: string;
      optimization: string;
      before_ms: number;
      after_ms: number;
      speedup_pct: number;
    }>;
  };
  postgres_tuning?: {
    queries?: Array<{
      id: string;
      title: string;
      before_ms: number;
      after_ms: number;
      before_buffers: number;
      after_buffers: number;
      speedup_pct: number;
    }>;
  };
  gharchive_spark?: {
    spark_master?: string;
    total_valid_events?: number;
    distinct_actors?: number;
    distinct_repos?: number;
    bot_traffic_share?: number;
    benchmarks?: Array<{
      name: string;
      baseline_seconds: number;
      optimized_seconds: number;
      speedup_pct: number;
    }>;
  };
}

interface TimePoint {
  timestamp: string;
  window_role: string;
  sessions: number;
  conv_actual: number;
  conv_pred: number;
  conv_lower: number;
  conv_upper: number;
  conv_z: number;
  cart_to_purchase_rate: number;
  duplicate_event_rate: number;
  missing_category_rate: number;
  total_revenue: number;
}

interface OverviewData {
  run_id: string | null;
  config_hash: string | null;
  spark_summary: {
    ingest?: { total_rows_ingested?: number };
    rollups?: { sessions?: number; hourly_slice_rows?: number; daily_brand_slice_rows?: number };
  };
  model_benchmarks: Array<{
    target: string;
    model_name: string;
    rmse: number;
    mae: number;
    conformal_coverage_90: number;
    mean_interval_width: number;
  }>;
  drift_summary: {
    train_end_date?: string;
    calibration_end_date?: string;
    calibration_z_mean?: number;
    monitoring_z_mean?: number;
    monitoring_z_std?: number;
  };
  data_contracts: {
    total_rows?: number;
    passed?: boolean;
    duplicate_event_rate?: number;
    null_rate_category_code?: number;
    violations?: string[];
  };
  spark_benchmarks: Array<{
    name: string;
    baseline_seconds: number;
    optimized_seconds: number;
    speedup_pct: number;
    partition_filters_verified?: boolean;
    broadcast_exchange_verified?: boolean;
  }>;
  fault_benchmark: {
    precision?: number;
    recall?: number;
    f1_score?: number;
    false_alarm_rate_per_slice_week?: number;
    mean_time_to_detection_hours?: number;
    root_cause_accuracy?: number;
  };
}

function fmtUsd(val: number | undefined): string {
  if (val === undefined || Number.isNaN(val)) return "$0";
  const sign = val < 0 ? "-" : "";
  return `${sign}$${Math.abs(val).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}

function ConformalTimelineChart({
  points,
  onsetTimestamp,
}: {
  points: TimePoint[];
  onsetTimestamp?: string;
}) {
  if (!points.length) {
    return (
      <div className="flex h-64 items-center justify-center rounded-lg border border-slate-800 bg-slate-950/50 text-sm text-slate-400">
        No timeseries points loaded for this slice.
      </div>
    );
  }

  const width = 820;
  const height = 270;
  const padL = 52;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const vals = points.flatMap((p) => [p.conv_actual, p.conv_pred, p.conv_lower, p.conv_upper]);
  const maxY = Math.max(0.05, ...vals) * 1.1;
  const minY = 0;

  const xOf = (i: number) => padL + (i / Math.max(points.length - 1, 1)) * innerW;
  const yOf = (v: number) => padT + innerH - ((v - minY) / Math.max(maxY - minY, 1e-6)) * innerH;

  const actualPath = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${xOf(i).toFixed(1)} ${yOf(p.conv_actual).toFixed(1)}`)
    .join(" ");
  const predPath = points
    .map((p, i) => `${i === 0 ? "M" : "L"} ${xOf(i).toFixed(1)} ${yOf(p.conv_pred).toFixed(1)}`)
    .join(" ");

  const upperPts = points.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.conv_upper).toFixed(1)}`);
  const lowerPts = [...points]
    .reverse()
    .map((p, idx) => {
      const origIdx = points.length - 1 - idx;
      return `${xOf(origIdx).toFixed(1)},${yOf(p.conv_lower).toFixed(1)}`;
    });
  const bandPoly = [...upperPts, ...lowerPts].join(" ");

  const monStartIdx = points.findIndex((p) => p.window_role === "monitoring");
  const onsetIdx = onsetTimestamp ? points.findIndex((p) => p.timestamp >= onsetTimestamp) : -1;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => minY + f * (maxY - minY));

  return (
    <div className="w-full overflow-x-auto">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full min-w-[620px]">
        {yTicks.map((tick, idx) => (
          <g key={idx}>
            <line
              x1={padL}
              y1={yOf(tick)}
              x2={width - padR}
              y2={yOf(tick)}
              stroke="#1e293b"
              strokeDasharray="3 3"
            />
            <text x={padL - 8} y={yOf(tick) + 4} textAnchor="end" fill="#94a3b8" fontSize="10">
              {(tick * 100).toFixed(1)}%
            </text>
          </g>
        ))}

        <polygon points={bandPoly} fill="rgba(56, 189, 248, 0.14)" />

        {monStartIdx > 0 && (
          <g>
            <line
              x1={xOf(monStartIdx)}
              y1={padT}
              x2={xOf(monStartIdx)}
              y2={height - padB}
              stroke="#64748b"
              strokeDasharray="4 4"
            />
            <text x={xOf(monStartIdx) + 4} y={padT + 10} fill="#94a3b8" fontSize="10">
              Monitoring Start
            </text>
          </g>
        )}

        {onsetIdx >= 0 && (
          <g>
            <line
              x1={xOf(onsetIdx)}
              y1={padT}
              x2={xOf(onsetIdx)}
              y2={height - padB}
              stroke="#f43f5e"
              strokeWidth="1.5"
              strokeDasharray="3 2"
            />
            <text x={xOf(onsetIdx) + 4} y={padT + 22} fill="#fb7185" fontSize="10">
              CUSUM Onset
            </text>
          </g>
        )}

        <path d={predPath} fill="none" stroke="#38bdf8" strokeWidth="1.5" strokeDasharray="5 3" />
        <path d={actualPath} fill="none" stroke="#e2e8f0" strokeWidth="1.7" />

        {points.map((p, i) => {
          const isAlert =
            p.window_role === "monitoring" &&
            (p.conv_actual < p.conv_lower || p.duplicate_event_rate > 0.03);
          if (!isAlert) return null;
          return (
            <circle
              key={i}
              cx={xOf(i)}
              cy={yOf(p.conv_actual)}
              r={3}
              fill={p.duplicate_event_rate > 0.03 ? "#f59e0b" : "#f43f5e"}
            />
          );
        })}

        {[0, Math.floor(points.length / 2), points.length - 1].map((idx) => (
          <text
            key={idx}
            x={xOf(idx)}
            y={height - 10}
            textAnchor={idx === 0 ? "start" : idx === points.length - 1 ? "end" : "middle"}
            fill="#94a3b8"
            fontSize="10"
          >
            {points[idx]?.timestamp.slice(5, 16)}
          </text>
        ))}
      </svg>
    </div>
  );
}

function WaterfallBars({ waterfall }: { waterfall: IncidentWaterfall }) {
  const items = [
    { label: "Volume Shift", value: waterfall.volume_shift_usd },
    { label: "View -> Cart", value: waterfall.view_to_cart_shift_usd },
    { label: "Cart -> Purchase", value: waterfall.cart_to_purchase_shift_usd },
    { label: "AOV / Price", value: waterfall.aov_shift_usd },
    { label: "Net Delta", value: waterfall.total_delta_usd },
  ];
  const maxAbs = Math.max(100, ...items.map((x) => Math.abs(x.value)));

  return (
    <div className="space-y-2">
      {items.map((item) => {
        const pct = Math.min(100, (Math.abs(item.value) / maxAbs) * 100);
        const isNeg = item.value < 0;
        const barColor =
          item.label === "Net Delta"
            ? isNeg
              ? "bg-rose-500"
              : "bg-emerald-500"
            : isNeg
              ? "bg-amber-500"
              : "bg-sky-500";
        return (
          <div key={item.label} className="grid grid-cols-12 items-center gap-2 text-xs">
            <span className="col-span-4 text-slate-300">{item.label}</span>
            <div className="col-span-5 h-2.5 overflow-hidden rounded bg-slate-800">
              <div className={`h-full ${barColor}`} style={{ width: `${pct}%` }} />
            </div>
            <span
              className={`col-span-3 text-right font-mono ${
                isNeg ? "text-rose-400" : "text-emerald-400"
              }`}
            >
              {fmtUsd(item.value)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export default function DiagnosticsWorkbenchPage() {
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [incidents, setIncidents] = useState<IncidentCard[]>([]);
  const [slices, setSlices] = useState<SliceRow[]>([]);
  const [brandSlices, setBrandSlices] = useState<BrandSliceRow[]>([]);
  const [telemetryAlerts, setTelemetryAlerts] = useState<TelemetryHourRow[]>([]);
  const [lakehouse, setLakehouse] = useState<LakehouseData>({});
  const [activeTab, setActiveTab] = useState<"slices" | "brands" | "contracts" | "lakehouse">("slices");
  const [selectedIncidentId, setSelectedIncidentId] = useState<string | null>(null);
  const [selectedSlice, setSelectedSlice] = useState<string>("");
  const [points, setPoints] = useState<TimePoint[]>([]);
  const [running, setRunning] = useState(false);
  const [staticMode, setStaticMode] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadAll() {
    const isLocalHost =
      typeof window !== "undefined" &&
      (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
    const forceStatic =
      process.env.NEXT_PUBLIC_STATIC_MODE === "true" ||
      (!isLocalHost && !process.env.NEXT_PUBLIC_API_URL);
    try {
      setError(null);
      let ovRes = forceStatic ? null : await fetch("/api/overview").catch(() => null);
      const useStatic = forceStatic || !ovRes || !ovRes.ok;
      setStaticMode(useStatic);

      const [ovR, incR, slR, brR, thR, lhR] = useStatic
        ? await Promise.all([
            fetch("/snapshot/overview.json"),
            fetch("/snapshot/incidents.json"),
            fetch("/snapshot/slices.json"),
            fetch("/snapshot/brand_slices.json"),
            fetch("/snapshot/telemetry_health.json"),
            fetch("/snapshot/lakehouse.json"),
          ])
        : await Promise.all([
            Promise.resolve(ovRes!),
            fetch("/api/incidents"),
            fetch("/api/slices"),
            fetch("/api/brand-slices"),
            fetch("/api/telemetry-health"),
            fetch("/api/lakehouse"),
          ]);

      if (!ovR.ok) throw new Error(`Dashboard snapshot failed (${ovR.status})`);
      const ovJson: OverviewData = await ovR.json();
      const incJson = await incR.json();
      const slJson = await slR.json();
      const brJson = await brR.json();
      const thJson = await thR.json();
      const lhJson: LakehouseData = await lhR.json();

      setOverview(ovJson);
      const incList: IncidentCard[] = incJson.incidents || [];
      setIncidents(incList);
      const slList: SliceRow[] = slJson.slices || [];
      setSlices(slList);
      setBrandSlices(brJson.brand_slices || []);
      const allHours: TelemetryHourRow[] = thJson.hourly_health || [];
      setTelemetryAlerts(allHours.filter((h) => !h.contract_passed));
      setLakehouse(lhJson);

      if (incList.length > 0 && !selectedIncidentId) {
        setSelectedIncidentId(incList[0].incident_id);
        setSelectedSlice(incList[0].affected_slices[0] || "");
      } else if (!selectedSlice && slList.length > 0) {
        setSelectedSlice(slList[0].slice_id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load diagnostics API");
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    if (!selectedSlice) return;
    const url = staticMode
      ? `/snapshot/timeseries/${encodeURIComponent(selectedSlice.replace("|", "__"))}.json`
      : `/api/timeseries?slice_id=${encodeURIComponent(selectedSlice)}`;
    fetch(url)
      .then((r) => r.json())
      .then((d) => setPoints(d.points || []))
      .catch(() => setPoints([]));
  }, [selectedSlice, staticMode]);

  const activeIncident = useMemo(
    () => incidents.find((i) => i.incident_id === selectedIncidentId) || incidents[0] || null,
    [incidents, selectedIncidentId]
  );

  async function handleRerun() {
    setRunning(true);
    try {
      await fetch("/api/pipeline/trigger", { method: "POST" });
      await loadAll();
    } finally {
      setRunning(false);
    }
  }

  const totalBusinessRisk = incidents
    .filter((i) => !i.is_data_bug)
    .reduce((acc, i) => acc + i.revenue_at_risk_usd, 0);
  const sparkBestSpeedup = Math.max(
    0,
    ...(overview?.spark_benchmarks || []).map((b) => b.speedup_pct || 0)
  );

  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      <header className="flex flex-col justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/80 p-5 sm:flex-row sm:items-center">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400" />
            <span className="text-xs font-semibold uppercase tracking-wider text-sky-400">
              PySpark + Conformal Baseline + BH-FDR Diagnostics
            </span>
          </div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-100">
            Distributed Funnel &amp; Systems-Change Triage Workbench
          </h1>
          <p className="mt-1 text-xs text-slate-400">
            Run: <span className="font-mono text-slate-200">{overview?.run_id || "loading..."}</span>{" "}
            &bull; Config Hash:{" "}
            <span className="font-mono text-slate-200">{overview?.config_hash || "--"}</span> &bull;
            Contracts:{" "}
            <span
              className={
                overview?.data_contracts?.passed ? "font-semibold text-emerald-400" : "text-amber-400"
              }
            >
              {overview?.data_contracts?.passed ? "PASSED" : "CHECK"}
            </span>
          </p>
        </div>
        {staticMode ? (
          <span className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-3.5 py-2 text-xs font-semibold text-emerald-300">
            Zero-Cost Read-Only Edge Mode (Cloudflare Protected)
          </span>
        ) : (
          <button
            onClick={handleRerun}
            disabled={running}
            className="rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
          >
            {running ? "Running Diagnostics..." : "Re-run Pipeline Scoring"}
          </button>
        )}
      </header>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-950/40 p-3 text-sm text-rose-200">
          {error} — Start the FastAPI server with <code className="font-mono">uvicorn app.api:app</code>.
        </div>
      )}

      {/* KPI Strip */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-xs text-slate-400">Events Processed (Spark Cluster + Lake)</div>
          <div className="mt-1 text-2xl font-bold text-slate-100">
            {(
              (overview?.spark_summary?.ingest?.total_rows_ingested || 0) +
              (lakehouse.gharchive_spark?.total_valid_events || 0)
            ).toLocaleString()}
          </div>
          <div className="mt-1 text-xs text-slate-400">
            {(lakehouse.gharchive_spark?.total_valid_events || 0).toLocaleString()} GH Archive JSON +{" "}
            {(overview?.spark_summary?.rollups?.sessions || 0).toLocaleString()} sessions
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-xs text-slate-400">Active Funnel Revenue at Risk</div>
          <div className="mt-1 text-2xl font-bold text-rose-400">{fmtUsd(totalBusinessRisk)}</div>
          <div className="mt-1 text-xs text-slate-400">
            {incidents.filter((i) => !i.is_data_bug).length} checkout/mix incidents &bull;{" "}
            {incidents.filter((i) => i.is_data_bug).length} telemetry bugs isolated
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-xs text-slate-400">Fault-Injection Benchmark (P / R / MTTD)</div>
          <div className="mt-1 text-2xl font-bold text-emerald-400">
            {((overview?.fault_benchmark?.precision || 0) * 100).toFixed(0)}% /{" "}
            {((overview?.fault_benchmark?.recall || 0) * 100).toFixed(0)}%
          </div>
          <div className="mt-1 text-xs text-slate-400">
            MTTD: {overview?.fault_benchmark?.mean_time_to_detection_hours ?? "--"}h &bull; FAR:{" "}
            {((overview?.fault_benchmark?.false_alarm_rate_per_slice_week || 0) * 100).toFixed(1)}%/wk
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <div className="text-xs text-slate-400">Peak Spark Optimization Speedup</div>
          <div className="mt-1 text-2xl font-bold text-sky-400">
            {sparkBestSpeedup.toFixed(1)}%
          </div>
          <div className="mt-1 text-xs text-slate-400">
            Hive Partition Pruning &amp; Broadcast + Salting
          </div>
        </div>
      </section>

      {/* Main Triage Grid */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Ranked Incident Queue */}
        <div className="space-y-3 lg:col-span-5">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
            Ranked Incident Queue ({incidents.length})
          </h2>
          {incidents.length === 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4 text-sm text-slate-400">
              No FDR-significant anomalies currently active.
            </div>
          )}
          {incidents.map((inc) => {
            const selected = activeIncident?.incident_id === inc.incident_id;
            return (
              <button
                key={inc.incident_id}
                onClick={() => {
                  setSelectedIncidentId(inc.incident_id);
                  if (inc.affected_slices[0]) setSelectedSlice(inc.affected_slices[0]);
                }}
                className={`w-full rounded-xl border p-4 text-left transition ${
                  selected
                    ? "border-sky-500 bg-slate-900 shadow-lg shadow-sky-950/30"
                    : "border-slate-800 bg-slate-900/50 hover:border-slate-700"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs text-slate-400">{inc.incident_id}</span>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        inc.is_data_bug
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-rose-500/20 text-rose-300"
                      }`}
                    >
                      {inc.is_data_bug ? "TELEMETRY BUG" : "BUSINESS DROP"}
                    </span>
                    <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] uppercase text-slate-300">
                      {inc.severity}
                    </span>
                  </div>
                </div>
                <div className="mt-2 font-semibold text-slate-100">{inc.title}</div>
                <div className="mt-1 text-xs text-slate-400">
                  Slices: <span className="font-mono text-slate-300">{inc.affected_slices.join(", ")}</span>
                </div>
                <div className="mt-3 flex items-center justify-between text-xs">
                  <span className="text-slate-400">
                    Onset: <span className="font-mono text-slate-300">{inc.onset_timestamp}</span>
                  </span>
                  <span className="font-mono font-semibold text-rose-300">
                    {inc.is_data_bug ? "Exposure " : "Risk "}
                    {fmtUsd(inc.revenue_at_risk_usd)}
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        {/* Timeline + Waterfall Detail */}
        <div className="space-y-5 lg:col-span-7">
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  Hourly Session Conversion vs. 90% Conformal Baseline
                </h2>
                <p className="text-xs text-slate-400">
                  Shaded band = split-conformal 90% interval; red dots = conversion breach; amber =
                  duplicate telemetry spike
                </p>
              </div>
              <select
                value={selectedSlice}
                onChange={(e) => setSelectedSlice(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200"
              >
                {slices.map((s) => (
                  <option key={s.slice_id} value={s.slice_id}>
                    {s.slice_id} {s.fdr_significant ? " [FLAGGED]" : ""}
                  </option>
                ))}
              </select>
            </div>
            <ConformalTimelineChart
              points={points}
              onsetTimestamp={activeIncident?.onset_timestamp}
            />
          </div>

          {activeIncident && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Additive Revenue Waterfall ({activeIncident.incident_id})
                </h3>
                <div className="mt-3">
                  <WaterfallBars waterfall={activeIncident.waterfall} />
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                  Triage Playbook &amp; Telemetry Signals
                </h3>
                <p className="mt-2 text-xs leading-relaxed text-slate-200">
                  {activeIncident.recommended_action}
                </p>
                <div className="mt-3 grid grid-cols-3 gap-2 border-t border-slate-800 pt-3 text-xs">
                  <div>
                    <div className="text-slate-400">Max Dup Rate</div>
                    <div className="font-mono font-semibold text-slate-100">
                      {((activeIncident.telemetry_signals.max_duplicate_event_rate || 0) * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400">Missing Cat</div>
                    <div className="font-mono font-semibold text-slate-100">
                      {((activeIncident.telemetry_signals.max_missing_category_rate || 0) * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400">CUSUM / q-val</div>
                    <div className="font-mono font-semibold text-slate-100">
                      {activeIncident.max_cusum_stat.toFixed(1)} / {activeIncident.min_fdr_q_value.toExponential(1)}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Bottom Benchmarks & FDR Screening Table */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <h2 className="mb-3 text-sm font-semibold text-slate-100">
            PySpark Optimization Benchmarks (Measured)
          </h2>
          <div className="space-y-3">
            {(overview?.spark_benchmarks || []).map((b, idx) => (
              <div key={idx} className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs">
                <div className="font-semibold text-slate-200">{b.name}</div>
                <div className="mt-2 flex items-center justify-between text-slate-400">
                  <span>
                    Baseline: <strong className="text-slate-200">{b.baseline_seconds}s</strong> &rarr;
                    Optimized: <strong className="text-emerald-400">{b.optimized_seconds}s</strong>
                  </span>
                  <span className="rounded bg-emerald-500/20 px-2 py-0.5 font-mono font-semibold text-emerald-300">
                    -{b.speedup_pct}% runtime
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <h2 className="mb-3 text-sm font-semibold text-slate-100">
            Baseline Model Comparison (Walk-Forward + Split-Conformal)
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-2">Target</th>
                  <th className="py-2 pr-2">Model</th>
                  <th className="py-2 pr-2 text-right">RMSE</th>
                  <th className="py-2 pr-2 text-right">90% Cov</th>
                </tr>
              </thead>
              <tbody>
                {(overview?.model_benchmarks || []).map((m, idx) => (
                  <tr key={idx} className="border-b border-slate-800/60 text-slate-200">
                    <td className="py-2 pr-2 font-mono">{m.target}</td>
                    <td className="py-2 pr-2">{m.model_name}</td>
                    <td className="py-2 pr-2 text-right font-mono">{m.rmse.toFixed(4)}</td>
                    <td className="py-2 pr-2 text-right font-mono text-emerald-400">
                      {(m.conformal_coverage_90 * 100).toFixed(1)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-100">
            Benjamini-Hochberg FDR Screening &amp; Telemetry Contract Gates
          </h2>
          <div className="flex gap-1.5 text-xs">
            <button
              onClick={() => setActiveTab("slices")}
              className={`rounded-lg px-3 py-1.5 font-medium transition ${
                activeTab === "slices"
                  ? "bg-sky-500 text-slate-950"
                  : "bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
            >
              Category-Tier Slices ({slices.length})
            </button>
            <button
              onClick={() => setActiveTab("brands")}
              className={`rounded-lg px-3 py-1.5 font-medium transition ${
                activeTab === "brands"
                  ? "bg-sky-500 text-slate-950"
                  : "bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
            >
              Category-Brand Slices ({brandSlices.length})
            </button>
            <button
              onClick={() => setActiveTab("contracts")}
              className={`rounded-lg px-3 py-1.5 font-medium transition ${
                activeTab === "contracts"
                  ? "bg-amber-500 text-slate-950"
                  : "bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
            >
              Contract Breaches ({telemetryAlerts.length})
            </button>
            <button
              onClick={() => setActiveTab("lakehouse")}
              className={`rounded-lg px-3 py-1.5 font-medium transition ${
                activeTab === "lakehouse"
                  ? "bg-emerald-500 text-slate-950"
                  : "bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
            >
              DLQ &amp; Query Tuning ({lakehouse.query_tuning?.queries?.length || 0})
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          {activeTab === "slices" && (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-3">Slice</th>
                  <th className="py-2 pr-3">Direction</th>
                  <th className="py-2 pr-3 text-right">CUSUM Max</th>
                  <th className="py-2 pr-3 text-right">Stouffer Z</th>
                  <th className="py-2 pr-3 text-right">BH-FDR q</th>
                  <th className="py-2 pr-3">Onset</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {slices.slice(0, 15).map((s) => (
                  <tr
                    key={s.slice_id}
                    onClick={() => setSelectedSlice(s.slice_id)}
                    className="cursor-pointer border-b border-slate-800/60 hover:bg-slate-800/40"
                  >
                    <td className="py-2 pr-3 font-mono text-slate-200">{s.slice_id}</td>
                    <td className="py-2 pr-3 text-slate-300">{s.cusum_direction}</td>
                    <td className="py-2 pr-3 text-right font-mono">{s.cusum_max_stat.toFixed(2)}</td>
                    <td className="py-2 pr-3 text-right font-mono">{s.stouffer_z.toFixed(2)}</td>
                    <td className="py-2 pr-3 text-right font-mono">{s.fdr_q_value.toExponential(2)}</td>
                    <td className="py-2 pr-3 font-mono text-slate-400">
                      {s.cusum_onset_timestamp || "--"}
                    </td>
                    <td className="py-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          s.fdr_significant
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {s.fdr_significant ? "FLAGGED" : "NOMINAL"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {activeTab === "brands" && (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-3">Category | Brand | Tier</th>
                  <th className="py-2 pr-3 text-right">Sessions/Day</th>
                  <th className="py-2 pr-3 text-right">Base Conv</th>
                  <th className="py-2 pr-3 text-right">Mon Conv</th>
                  <th className="py-2 pr-3 text-right">CUSUM</th>
                  <th className="py-2 pr-3 text-right">BH-FDR q</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {brandSlices.slice(0, 20).map((b) => (
                  <tr
                    key={b.brand_slice_id}
                    onClick={() => setSelectedSlice(`${b.category_l1}|${b.price_tier}`)}
                    className="cursor-pointer border-b border-slate-800/60 hover:bg-slate-800/40"
                  >
                    <td className="py-2 pr-3 font-mono text-slate-200">{b.brand_slice_id}</td>
                    <td className="py-2 pr-3 text-right font-mono">{b.mean_daily_sessions}</td>
                    <td className="py-2 pr-3 text-right font-mono">
                      {(b.baseline_conv_rate * 100).toFixed(2)}%
                    </td>
                    <td className="py-2 pr-3 text-right font-mono">
                      {(b.monitoring_conv_rate * 100).toFixed(2)}%
                    </td>
                    <td className="py-2 pr-3 text-right font-mono">{b.cusum_max_stat.toFixed(2)}</td>
                    <td className="py-2 pr-3 text-right font-mono">{b.fdr_q_value.toExponential(2)}</td>
                    <td className="py-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          b.fdr_significant
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {b.fdr_significant ? "FLAGGED" : "NOMINAL"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {activeTab === "contracts" && (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Hour (UTC)</th>
                  <th className="py-2 pr-3 text-right">Events</th>
                  <th className="py-2 pr-3 text-right">Dup Rate</th>
                  <th className="py-2 pr-3 text-right">Null Cat</th>
                  <th className="py-2">Violations</th>
                </tr>
              </thead>
              <tbody>
                {telemetryAlerts.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-4 text-center text-slate-400">
                      All hourly telemetry contract gates passed.
                    </td>
                  </tr>
                ) : (
                  telemetryAlerts.slice(0, 20).map((h, idx) => (
                    <tr key={idx} className="border-b border-slate-800/60 text-slate-200">
                      <td className="py-2 pr-3 font-mono">{h.event_date}</td>
                      <td className="py-2 pr-3 font-mono">{String(h.event_hour).padStart(2, "0")}:00</td>
                      <td className="py-2 pr-3 text-right font-mono">{h.total_events}</td>
                      <td className="py-2 pr-3 text-right font-mono text-amber-400">
                        {(h.duplicate_event_rate * 100).toFixed(2)}%
                      </td>
                      <td className="py-2 pr-3 text-right font-mono">
                        {(h.null_category_rate * 100).toFixed(2)}%
                      </td>
                      <td className="py-2 font-mono text-amber-300">{h.flags.join(", ")}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {activeTab === "lakehouse" && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs">
                  <div className="text-slate-400">JSON Logs Validated</div>
                  <div className="mt-1 font-mono text-base font-semibold text-slate-100">
                    {(lakehouse.ingestion_dlq?.valid_records || 0).toLocaleString()} /{" "}
                    {(lakehouse.ingestion_dlq?.total_records || 0).toLocaleString()}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs">
                  <div className="text-slate-400">Quarantined DLQ Rate</div>
                  <div className="mt-1 font-mono text-base font-semibold text-amber-400">
                    {lakehouse.ingestion_dlq?.dlq_records || 0} (
                    {((lakehouse.ingestion_dlq?.dlq_rate || 0) * 100).toFixed(2)}%)
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs">
                  <div className="text-slate-400">NoSQL Session Docs</div>
                  <div className="mt-1 font-mono text-base font-semibold text-sky-400">
                    {(lakehouse.ingestion_dlq?.nosql_total_documents || 0).toLocaleString()}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs">
                  <div className="text-slate-400">Freshness &amp; Order Latency</div>
                  <div className="mt-1 font-mono text-base font-semibold text-emerald-400">
                    {lakehouse.observability?.freshness_ok ? "SLA OK" : "CHECK"} &bull;{" "}
                    {lakehouse.observability?.latest_order_latency_ms ?? "--"} ms
                  </div>
                </div>
              </div>
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-2 pr-3">Engine / Query</th>
                    <th className="py-2 pr-3">Optimization</th>
                    <th className="py-2 pr-3 text-right">Before</th>
                    <th className="py-2 pr-3 text-right">After</th>
                    <th className="py-2 text-right">Speedup</th>
                  </tr>
                </thead>
                <tbody>
                  {(lakehouse.postgres_tuning?.queries || []).map((q) => (
                    <tr key={q.id} className="border-b border-slate-800/60 text-slate-200">
                      <td className="py-2 pr-3 font-semibold text-sky-300">
                        {q.id} (Postgres 16)
                      </td>
                      <td className="py-2 pr-3 text-slate-400">
                        {q.title} ({q.before_buffers} &rarr; {q.after_buffers} buffers)
                      </td>
                      <td className="py-2 pr-3 text-right font-mono">{q.before_ms} ms</td>
                      <td className="py-2 pr-3 text-right font-mono text-emerald-400">{q.after_ms} ms</td>
                      <td className="py-2 text-right font-mono font-semibold text-emerald-300">
                        -{q.speedup_pct}%
                      </td>
                    </tr>
                  ))}
                  {(lakehouse.query_tuning?.queries || []).map((q) => (
                    <tr key={q.id} className="border-b border-slate-800/60 text-slate-200">
                      <td className="py-2 pr-3 font-semibold">
                        {q.id} (DuckDB): {q.title}
                      </td>
                      <td className="py-2 pr-3 text-slate-400">{q.optimization}</td>
                      <td className="py-2 pr-3 text-right font-mono">{q.before_ms} ms</td>
                      <td className="py-2 pr-3 text-right font-mono text-emerald-400">{q.after_ms} ms</td>
                      <td className="py-2 text-right font-mono font-semibold text-emerald-300">
                        -{q.speedup_pct}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
