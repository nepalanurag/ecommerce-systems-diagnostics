"use client";

import React, { useEffect, useMemo, useState } from "react";
import { ConformalChart } from "./components/ConformalChart";
import { LakehouseView } from "./components/LakehouseView";
import { ModelsView } from "./components/ModelsView";
import { WaterfallBridge } from "./components/WaterfallBridge";
import {
  fmtUsd,
  type BrandSliceRow,
  type IncidentCard,
  type LakehouseData,
  type OverviewData,
  type SliceRow,
  type TelemetryHourRow,
  type TimePoint,
} from "./components/types";

type WorkspaceView = "triage" | "lakehouse" | "models";
type ScreeningTab = "slices" | "brands" | "contracts";

function ShieldStatusIcon({ healthy }: { healthy: boolean }) {
  if (healthy) {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M8 1.75 3 3.75v4c0 3.25 2.15 5.6 5 6.5 2.85-.9 5-3.25 5-6.5v-4L8 1.75Z" />
        <path d="m5.75 8 1.5 1.5 3-3" />
      </svg>
    );
  }
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 2.25 14 13H2L8 2.25Z" />
      <path d="M8 6.25v3" />
      <path d="M8 11.25h.01" />
    </svg>
  );
}

function NavIcon({ view }: { view: WorkspaceView }) {
  const props = {
    width: 15,
    height: 15,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  if (view === "triage") {
    return (
      <svg {...props}>
        <path d="M2 10.5 5.5 7l3 2.5L14 4" />
        <path d="M10.5 4H14v3.5" />
      </svg>
    );
  }
  if (view === "lakehouse") {
    return (
      <svg {...props}>
        <ellipse cx="8" cy="3.5" rx="5" ry="1.75" />
        <path d="M3 3.5v9c0 1 2.25 1.75 5 1.75s5-.75 5-1.75v-9" />
        <path d="M3 8c0 1 2.25 1.75 5 1.75s5-.75 5-1.75" />
      </svg>
    );
  }
  return (
    <svg {...props}>
      <rect x="2.5" y="9" width="3" height="4.5" rx="0.75" />
      <rect x="6.5" y="5.5" width="3" height="8" rx="0.75" />
      <rect x="10.5" y="2.5" width="3" height="11" rx="0.75" />
    </svg>
  );
}

export default function DiagnosticsWorkbenchPage() {
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [incidents, setIncidents] = useState<IncidentCard[]>([]);
  const [slices, setSlices] = useState<SliceRow[]>([]);
  const [brandSlices, setBrandSlices] = useState<BrandSliceRow[]>([]);
  const [telemetryAlerts, setTelemetryAlerts] = useState<TelemetryHourRow[]>([]);
  const [lakehouse, setLakehouse] = useState<LakehouseData>({});

  const [workspace, setWorkspace] = useState<WorkspaceView>("triage");
  const [screeningTab, setScreeningTab] = useState<ScreeningTab>("slices");
  const [flaggedOnly, setFlaggedOnly] = useState<boolean>(false);
  const [sliceQuery, setSliceQuery] = useState<string>("");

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
      const ovRes = forceStatic ? null : await fetch("/api/overview").catch(() => null);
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

      if (!ovR.ok) throw new Error(`Snapshot fetch failed with HTTP ${ovR.status}`);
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
        const firstValid =
          incList[0].affected_slices.find((s) => slList.some((sl) => sl.slice_id === s)) ||
          slList[0]?.slice_id ||
          "";
        setSelectedSlice(firstValid);
      } else if (!selectedSlice && slList.length > 0) {
        setSelectedSlice(slList[0].slice_id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load diagnostics telemetry");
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

  const filteredSlices = useMemo(() => {
    const q = sliceQuery.trim().toLowerCase();
    return slices.filter((s) => {
      if (flaggedOnly && !s.fdr_significant) return false;
      if (q && !s.slice_id.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [slices, flaggedOnly, sliceQuery]);

  const filteredBrands = useMemo(() => {
    const q = sliceQuery.trim().toLowerCase();
    return brandSlices.filter((b) => {
      if (flaggedOnly && !b.fdr_significant) return false;
      if (q && !b.brand_slice_id.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [brandSlices, flaggedOnly, sliceQuery]);

  async function handleRerun() {
    setRunning(true);
    try {
      const resp = await fetch("/api/pipeline/trigger", { method: "POST" });
      if (!resp.ok) {
        const msg = await resp.text();
        throw new Error(msg || `Trigger rejected (${resp.status})`);
      }
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Pipeline trigger failed");
    } finally {
      setRunning(false);
    }
  }

  const totalEventsProcessed =
    (overview?.data_contracts?.total_rows || 0) +
    (lakehouse.gharchive_spark?.total_valid_events ||
      overview?.gharchive_spark?.total_valid_events ||
      0);

  const totalBusinessRisk = incidents
    .filter((i) => !i.is_data_bug)
    .reduce((acc, i) => acc + i.revenue_at_risk_usd, 0);

  const bestSparkGain = Math.max(
    0,
    ...(overview?.spark_benchmarks || []).map((b) => b.speedup_pct || 0),
    ...(lakehouse.gharchive_spark?.benchmarks || []).map((b) => b.speedup_pct || 0)
  );

  const contractsHealthy = Boolean(overview?.data_contracts?.passed);

  const navItems: Array<{ id: WorkspaceView; label: string }> = [
    { id: "triage", label: "Incident triage" },
    { id: "lakehouse", label: "Data lakehouse" },
    { id: "models", label: "Models & drift" },
  ];

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-ink)] lg:flex">
      {/* Quiet Studio Sidebar (Desktop) */}
      <aside className="hidden w-60 shrink-0 flex-col justify-between border-r border-[var(--border-hairline)] bg-[var(--bg-sidebar)] px-4 py-6 lg:sticky lg:top-0 lg:flex lg:h-screen">
        <div className="space-y-6">
          <div className="px-2">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[var(--accent-primary)] text-xs font-bold text-white">
                D
              </span>
              <span className="text-sm font-bold tracking-tight text-[var(--text-ink)]">
                Funnel Watch
              </span>
            </div>
            <p className="mt-1.5 text-xs text-[var(--text-subtle)]">
              Clickstream &amp; telemetry diagnostics
            </p>
          </div>

          <nav aria-label="Primary workspace navigation" className="space-y-1">
            {navItems.map((item) => {
              const active = workspace === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setWorkspace(item.id)}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium whitespace-nowrap transition-colors ${
                    active
                      ? "bg-[var(--accent-soft)] text-[var(--accent-primary)]"
                      : "text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)]"
                  }`}
                >
                  <NavIcon view={item.id} />
                  {item.label}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Quiet Metadata Anchor */}
        <div className="space-y-3 border-t border-[var(--border-hairline)] px-2 pt-4 text-xs">
          <div
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${
              contractsHealthy
                ? "bg-[var(--status-healthy-soft)] text-[var(--status-healthy)]"
                : "bg-[var(--status-telemetry-soft)] text-[var(--status-telemetry)]"
            }`}
          >
            <ShieldStatusIcon healthy={contractsHealthy} />
            {contractsHealthy ? "Contracts healthy" : "Inspect contracts"}
          </div>

          <div className="space-y-1 text-[11px] text-[var(--text-subtle)]">
            <div className="flex justify-between gap-2">
              <span>Run</span>
              <span className="font-mono-tabular truncate text-[var(--text-muted)]">
                {overview?.run_id?.slice(-10) || "loading"}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span>Config</span>
              <span className="font-mono-tabular text-[var(--text-muted)]">
                {overview?.config_hash?.slice(0, 8) || "--"}
              </span>
            </div>
          </div>

          {staticMode ? (
            <div className="rounded-lg bg-[var(--bg-subtle)] px-3 py-2 text-[11px] font-medium text-[var(--text-muted)]">
              Read-only edge snapshot
            </div>
          ) : (
            <button
              type="button"
              onClick={handleRerun}
              disabled={running}
              className="w-full rounded-lg bg-[var(--accent-primary)] px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:cursor-not-allowed disabled:bg-[var(--bg-subtle)] disabled:text-[var(--text-muted)]"
            >
              {running ? "Scoring..." : "Run pipeline check"}
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Header Bar */}
      <header className="sticky top-0 z-20 border-b border-[var(--border-hairline)] bg-[var(--bg-sidebar)]/95 px-4 py-3 backdrop-blur-xs lg:hidden">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[var(--accent-primary)] text-xs font-bold text-white">
              D
            </span>
            <span className="text-sm font-bold text-[var(--text-ink)]">Funnel Watch</span>
          </div>
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
              contractsHealthy
                ? "bg-[var(--status-healthy-soft)] text-[var(--status-healthy)]"
                : "bg-[var(--status-telemetry-soft)] text-[var(--status-telemetry)]"
            }`}
          >
            <ShieldStatusIcon healthy={contractsHealthy} />
            {contractsHealthy ? "Healthy" : "Check"}
          </span>
        </div>

        <nav
          aria-label="Mobile workspace navigation"
          className="mt-3 grid grid-cols-3 gap-1 rounded-lg bg-[var(--bg-subtle)] p-1 text-xs"
        >
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setWorkspace(item.id)}
              className={`rounded-md px-2 py-1.5 font-medium whitespace-nowrap transition-colors ${
                workspace === item.id
                  ? "bg-[var(--bg-surface)] text-[var(--text-ink)] shadow-xs"
                  : "text-[var(--text-muted)]"
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      {/* Main Studio Canvas */}
      <main className="min-w-0 flex-1">
        <div className="mx-auto max-w-6xl space-y-8 px-5 py-7 sm:px-8 lg:py-9">
          {/* Open Studio Title + Spacious Unboxed Summary Numbers */}
          <div className="space-y-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h1 className="text-xl font-bold tracking-tight text-[var(--text-ink)] sm:text-2xl">
                  {workspace === "triage"
                    ? "Incident triage"
                    : workspace === "lakehouse"
                      ? "Lakehouse & SQL tuning"
                      : "Models & drift calibration"}
                </h1>
                <p className="mt-1 text-sm text-[var(--text-muted)]">
                  {workspace === "triage"
                    ? "Separate true checkout regressions from upstream clickstream logging errors."
                    : workspace === "lakehouse"
                      ? "Multi-source Spark ingestion, JSON dead-letter quarantine, and PostgreSQL index gains."
                      : "Conformal prediction coverage, 15-scenario stress accuracy, and score audit log."}
                </p>
              </div>
            </div>

            {error && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--status-breach-soft)] px-4 py-3 text-xs text-[var(--status-breach)]">
                <span>{error}</span>
                <button
                  type="button"
                  onClick={loadAll}
                  className="rounded-md bg-white px-2.5 py-1 font-medium text-[var(--status-breach)] shadow-xs"
                >
                  Retry
                </button>
              </div>
            )}

            {/* Unboxed Architectural Summary Metrics */}
            {workspace === "triage" && (
              <div className="grid grid-cols-2 gap-x-8 gap-y-5 border-y border-[var(--border-hairline)] py-5 lg:grid-cols-4">
                <div>
                  <div className="text-xs font-medium text-[var(--text-muted)]">Events analyzed</div>
                  <div className="font-mono-tabular mt-1 text-2xl font-bold tracking-tight text-[var(--text-ink)]">
                    {(totalEventsProcessed / 1_000_000).toFixed(2)}M
                  </div>
                  <div className="mt-0.5 text-xs text-[var(--text-subtle)]">
                    Clickstream &amp; JSON streams
                  </div>
                </div>

                <div>
                  <div className="text-xs font-medium text-[var(--text-muted)]">
                    Revenue at risk
                  </div>
                  <div className="font-mono-tabular mt-1 text-2xl font-bold tracking-tight text-[var(--status-breach)]">
                    {fmtUsd(totalBusinessRisk)}
                  </div>
                  <div className="mt-0.5 text-xs text-[var(--text-subtle)]">
                    {incidents.filter((i) => !i.is_data_bug).length} checkout drop active
                  </div>
                </div>

                <div>
                  <div className="text-xs font-medium text-[var(--text-muted)]">
                    Benchmark precision
                  </div>
                  <div className="font-mono-tabular mt-1 text-2xl font-bold tracking-tight text-[var(--accent-primary)]">
                    {((overview?.fault_benchmark?.precision || 0) * 100).toFixed(1)}%
                  </div>
                  <div className="mt-0.5 text-xs text-[var(--text-subtle)]">
                    {((overview?.fault_benchmark?.recall || 0) * 100).toFixed(0)}% recall,{" "}
                    {overview?.fault_benchmark?.mean_time_to_detection_hours ?? "--"}h MTTD
                  </div>
                </div>

                <div>
                  <div className="text-xs font-medium text-[var(--text-muted)]">
                    Peak Spark speedup
                  </div>
                  <div className="font-mono-tabular mt-1 text-2xl font-bold tracking-tight text-[var(--status-healthy)]">
                    -{bestSparkGain.toFixed(1)}%
                  </div>
                  <div className="mt-0.5 text-xs text-[var(--text-subtle)]">
                    Parquet partition pruning
                  </div>
                </div>
              </div>
            )}
          </div>

          {workspace === "lakehouse" && (
            <LakehouseView lakehouse={lakehouse} overview={overview} />
          )}

          {workspace === "models" && <ModelsView overview={overview} />}

          {workspace === "triage" && (
            <>
              {/* Primary Workspace Split */}
              <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                {/* Left Column: Ranked Incidents + Action */}
                <div className="min-w-0 space-y-5 lg:col-span-4">
                  <div className="flex items-baseline justify-between">
                    <h2 className="text-sm font-semibold text-[var(--text-ink)]">
                      Active incidents ({incidents.length})
                    </h2>
                  </div>

                  {incidents.length === 0 ? (
                    <div className="studio-card p-5 text-xs text-[var(--text-muted)]">
                      No anomalies currently flagged across monitored slices.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {incidents.map((inc) => {
                        const selected = activeIncident?.incident_id === inc.incident_id;
                        return (
                          <button
                            key={inc.incident_id}
                            type="button"
                            onClick={() => {
                              setSelectedIncidentId(inc.incident_id);
                              const validSlice =
                                inc.affected_slices.find((s) =>
                                  slices.some((sl) => sl.slice_id === s)
                                ) ||
                                slices.find(
                                  (sl) => sl.category_l1 === inc.affected_slices[0]?.split("|")[0]
                                )?.slice_id;
                              if (validSlice) setSelectedSlice(validSlice);
                            }}
                            style={
                              selected ? { boxShadow: "var(--shadow-card-active)" } : undefined
                            }
                            className={`studio-card hover-surface w-full p-4 text-left transition-colors ${
                              selected ? "bg-[var(--bg-surface)]" : "opacity-90 hover:opacity-100"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span
                                className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                                  inc.is_data_bug
                                    ? "bg-[var(--status-telemetry-soft)] text-[var(--status-telemetry)]"
                                    : "bg-[var(--status-breach-soft)] text-[var(--status-breach)]"
                                }`}
                              >
                                {inc.is_data_bug ? "Telemetry replay bug" : "Checkout drop"}
                              </span>
                              <span className="font-mono-tabular text-[11px] text-[var(--text-subtle)]">
                                {inc.incident_id}
                              </span>
                            </div>

                            <div className="mt-2.5 text-sm font-semibold leading-snug text-[var(--text-ink)]">
                              {inc.title.replace(
                                /^(Funnel Regression|Telemetry Bug):\s*/i,
                                ""
                              )}
                            </div>

                            <div className="mt-3 flex items-center justify-between text-xs">
                              <span className="font-mono-tabular text-[var(--text-muted)]">
                                {inc.onset_timestamp.slice(5, 16)}
                              </span>
                              <span
                                className={`font-mono-tabular font-semibold ${
                                  inc.is_data_bug
                                    ? "text-[var(--status-telemetry)]"
                                    : "text-[var(--status-breach)]"
                                }`}
                              >
                                {fmtUsd(inc.revenue_at_risk_usd)}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {activeIncident && (
                    <div className="studio-card p-5">
                      <h3 className="text-sm font-semibold text-[var(--text-ink)]">
                        Recommended action
                      </h3>
                      <p className="mt-2 text-xs leading-relaxed text-[var(--text-muted)]">
                        {activeIncident.recommended_action}
                      </p>
                      <div className="mt-4 flex items-center justify-between border-t border-[var(--border-hairline)] pt-3 text-xs">
                        <div>
                          <div className="text-[11px] text-[var(--text-subtle)]">Dup rate</div>
                          <div className="font-mono-tabular font-semibold text-[var(--text-ink)]">
                            {((activeIncident.telemetry_signals.max_duplicate_event_rate || 0) * 100).toFixed(1)}%
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[var(--text-subtle)]">Null category</div>
                          <div className="font-mono-tabular font-semibold text-[var(--text-ink)]">
                            {((activeIncident.telemetry_signals.max_missing_category_rate || 0) * 100).toFixed(1)}%
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="text-[11px] text-[var(--text-subtle)]">BH-FDR q</div>
                          <div className="font-mono-tabular font-semibold text-[var(--text-ink)]">
                            {activeIncident.min_fdr_q_value.toExponential(1)}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Right Column: Conversion Timeline + Revenue Impact Bridge */}
                <div className="min-w-0 space-y-6 lg:col-span-8">
                  <div className="studio-card p-6">
                    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h2 className="text-base font-semibold text-[var(--text-ink)]">
                          Conversion timeline
                        </h2>
                        <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                          Observed rate compared against calibrated 90% conformal bounds
                        </p>
                      </div>

                      <select
                        aria-label="Select product slice"
                        value={selectedSlice}
                        onChange={(e) => setSelectedSlice(e.target.value)}
                        className="font-mono-tabular rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-3 py-1.5 text-base text-[var(--text-ink)] sm:text-xs"
                      >
                        {slices.map((s) => (
                          <option key={s.slice_id} value={s.slice_id}>
                            {s.slice_id} {s.fdr_significant ? "• Flagged" : ""}
                          </option>
                        ))}
                      </select>
                    </div>

                    <ConformalChart
                      points={points}
                      onsetTimestamp={activeIncident?.onset_timestamp}
                    />
                  </div>

                  {activeIncident && (
                    <div className="studio-card p-6">
                      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
                        <div>
                          <h3 className="text-base font-semibold text-[var(--text-ink)]">
                            Revenue impact breakdown
                          </h3>
                          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                            Volume, add-to-cart, checkout, and order-value contributions for{" "}
                            {activeIncident.incident_id}
                          </p>
                        </div>
                        <span className="font-mono-tabular text-xs text-[var(--text-subtle)]">
                          Detected {activeIncident.detected_timestamp.slice(5, 16)}
                        </span>
                      </div>
                      <WaterfallBridge waterfall={activeIncident.waterfall} />
                    </div>
                  )}
                </div>
              </section>

              {/* Monitored Segments Table */}
              <section className="studio-card p-6">
                <div className="mb-5 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                  <div>
                    <h2 className="text-base font-semibold text-[var(--text-ink)]">
                      Monitored product segments
                    </h2>
                    <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                      Click a segment to inspect its timeline above
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="search"
                      value={sliceQuery}
                      onChange={(e) => setSliceQuery(e.target.value)}
                      placeholder="Filter segments..."
                      aria-label="Filter segments"
                      className="rounded-lg border border-[var(--border-control)] bg-[var(--bg-surface)] px-3 py-1.5 text-base text-[var(--text-ink)] placeholder:text-[var(--text-subtle)] sm:text-xs"
                    />

                    <button
                      type="button"
                      onClick={() => setFlaggedOnly((v) => !v)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                        flaggedOnly
                          ? "bg-[var(--status-breach)] text-white"
                          : "bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                      }`}
                    >
                      Flagged only
                    </button>

                    <div className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-1 text-xs">
                      {[
                        { id: "slices", label: `Slices (${slices.length})` },
                        { id: "brands", label: `Brands (${brandSlices.length})` },
                        { id: "contracts", label: `Alerts (${telemetryAlerts.length})` },
                      ].map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setScreeningTab(t.id as ScreeningTab)}
                          className={`rounded-md px-2.5 py-1 font-medium whitespace-nowrap ${
                            screeningTab === t.id
                              ? "bg-[var(--bg-surface)] text-[var(--text-ink)] shadow-xs"
                              : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="scroll-contain overflow-x-auto">
                  {screeningTab === "slices" && (
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-[var(--border-hairline)] text-[var(--text-subtle)]">
                          <th className="py-3 pr-3 font-medium">Segment</th>
                          <th className="py-3 pr-3 font-medium">Direction</th>
                          <th className="py-3 pr-3 text-right font-medium">CUSUM</th>
                          <th className="py-3 pr-3 text-right font-medium">Stouffer Z</th>
                          <th className="py-3 pr-3 text-right font-medium">FDR q-value</th>
                          <th className="py-3 pr-3 font-medium">Onset UTC</th>
                          <th className="py-3 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredSlices.slice(0, 18).map((s) => (
                          <tr
                            key={s.slice_id}
                            onClick={() => setSelectedSlice(s.slice_id)}
                            className={`hover-surface cursor-pointer border-b border-[var(--border-hairline)] transition-colors ${
                              selectedSlice === s.slice_id ? "bg-[var(--accent-soft)]" : ""
                            }`}
                          >
                            <td className="font-mono-tabular py-3.5 pr-3 font-medium text-[var(--text-ink)]">
                              {s.slice_id}
                            </td>
                            <td className="py-3.5 pr-3 text-[var(--text-muted)]">
                              {s.cusum_direction}
                            </td>
                            <td className="font-mono-tabular py-3.5 pr-3 text-right">
                              {s.cusum_max_stat.toFixed(1)}
                            </td>
                            <td className="font-mono-tabular py-3.5 pr-3 text-right">
                              {s.stouffer_z.toFixed(2)}
                            </td>
                            <td className="font-mono-tabular py-3.5 pr-3 text-right">
                              {s.fdr_q_value.toExponential(1)}
                            </td>
                            <td className="font-mono-tabular py-3.5 pr-3 text-[var(--text-muted)]">
                              {s.cusum_onset_timestamp ? s.cusum_onset_timestamp.slice(5, 16) : "--"}
                            </td>
                            <td className="py-3.5">
                              <span
                                className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                                  s.fdr_significant
                                    ? "bg-[var(--status-breach-soft)] text-[var(--status-breach)]"
                                    : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                }`}
                              >
                                {s.fdr_significant ? "Flagged" : "Nominal"}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {screeningTab === "brands" && (
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-[var(--border-hairline)] text-[var(--text-subtle)]">
                          <th className="py-3 pr-3 font-medium">Category | Brand | Tier</th>
                          <th className="py-3 pr-3 text-right font-medium">Sessions / day</th>
                          <th className="py-3 pr-3 text-right font-medium">Baseline conv</th>
                          <th className="py-3 pr-3 text-right font-medium">Current conv</th>
                          <th className="py-3 pr-3 text-right font-medium">FDR q-value</th>
                          <th className="py-3 font-medium">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredBrands.slice(0, 18).map((b) => {
                          const exactSlice = `${b.category_l1}|${b.price_tier}`;
                          const targetSlice =
                            slices.find((sl) => sl.slice_id === exactSlice)?.slice_id ||
                            slices.find((sl) => sl.category_l1 === b.category_l1)?.slice_id ||
                            exactSlice;
                          return (
                            <tr
                              key={b.brand_slice_id}
                              onClick={() => setSelectedSlice(targetSlice)}
                              className="hover-surface cursor-pointer border-b border-[var(--border-hairline)]"
                            >
                              <td className="font-mono-tabular py-3.5 pr-3 font-medium text-[var(--text-ink)]">
                                {b.brand_slice_id}
                              </td>
                              <td className="font-mono-tabular py-3.5 pr-3 text-right">
                                {b.mean_daily_sessions}
                              </td>
                              <td className="font-mono-tabular py-3.5 pr-3 text-right">
                                {(b.baseline_conv_rate * 100).toFixed(2)}%
                              </td>
                              <td className="font-mono-tabular py-3.5 pr-3 text-right">
                                {(b.monitoring_conv_rate * 100).toFixed(2)}%
                              </td>
                              <td className="font-mono-tabular py-3.5 pr-3 text-right">
                                {b.fdr_q_value.toExponential(1)}
                              </td>
                              <td className="py-3.5">
                                <span
                                  className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                                    b.fdr_significant
                                      ? "bg-[var(--status-breach-soft)] text-[var(--status-breach)]"
                                      : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                  }`}
                                >
                                  {b.fdr_significant ? "Flagged" : "Nominal"}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  )}

                  {screeningTab === "contracts" && (
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-[var(--border-hairline)] text-[var(--text-subtle)]">
                          <th className="py-3 pr-3 font-medium">Date</th>
                          <th className="py-3 pr-3 font-medium">Hour UTC</th>
                          <th className="py-3 pr-3 text-right font-medium">Events</th>
                          <th className="py-3 pr-3 text-right font-medium">Dup rate</th>
                          <th className="py-3 pr-3 text-right font-medium">Null category</th>
                          <th className="py-3 font-medium">Violations</th>
                        </tr>
                      </thead>
                      <tbody>
                        {telemetryAlerts.length === 0 ? (
                          <tr>
                            <td colSpan={6} className="py-6 text-center text-[var(--text-muted)]">
                              All hourly clickstream schema and duplicate-rate contracts passed.
                            </td>
                          </tr>
                        ) : (
                          telemetryAlerts.slice(0, 18).map((h, idx) => (
                            <tr key={idx} className="border-b border-[var(--border-hairline)]">
                              <td className="font-mono-tabular py-3.5 pr-3">{h.event_date}</td>
                              <td className="font-mono-tabular py-3.5 pr-3">
                                {String(h.event_hour).padStart(2, "0")}:00
                              </td>
                              <td className="font-mono-tabular py-3.5 pr-3 text-right">
                                {h.total_events.toLocaleString()}
                              </td>
                              <td className="font-mono-tabular py-3.5 pr-3 text-right font-semibold text-[var(--status-telemetry)]">
                                {(h.duplicate_event_rate * 100).toFixed(2)}%
                              </td>
                              <td className="font-mono-tabular py-3.5 pr-3 text-right">
                                {(h.null_category_rate * 100).toFixed(2)}%
                              </td>
                              <td className="font-mono-tabular py-3.5 text-[var(--status-telemetry)]">
                                {h.flags.join(", ")}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  )}
                </div>
              </section>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
