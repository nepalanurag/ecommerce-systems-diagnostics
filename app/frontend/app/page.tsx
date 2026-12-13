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
        width="13"
        height="13"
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
      width="13"
      height="13"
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

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-ink)]">
      {/* Sticky Diagnostic Header Rail */}
      <header className="sticky top-0 z-20 border-b border-[var(--border-rule)] bg-[var(--bg-surface)]/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-7xl flex-col justify-between gap-3 px-4 py-3.5 sm:px-6 lg:flex-row lg:items-center">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="heading-balance text-lg font-bold tracking-tight text-[var(--text-ink)]">
                Funnel &amp; Systems-Change Diagnostics
              </h1>
              <span
                className={`inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                  contractsHealthy
                    ? "border-[var(--status-healthy)]/30 bg-[var(--status-healthy-soft)] text-[var(--status-healthy)]"
                    : "border-[var(--status-telemetry)]/30 bg-[var(--status-telemetry-soft)] text-[var(--status-telemetry)]"
                }`}
              >
                <ShieldStatusIcon healthy={contractsHealthy} />
                {contractsHealthy ? "Contracts healthy" : "Inspect contracts"}
              </span>
              {staticMode ? (
                <span className="rounded-[var(--radius-control)] border border-[var(--border-rule)] bg-[var(--bg-inset)] px-2 py-0.5 text-[11px] font-medium whitespace-nowrap text-[var(--text-muted)]">
                  Edge snapshot
                </span>
              ) : (
                <button
                  type="button"
                  onClick={handleRerun}
                  disabled={running}
                  className="min-h-[30px] rounded-[var(--radius-control)] border border-[var(--accent-primary)] bg-[var(--accent-primary)] px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:cursor-not-allowed disabled:border-[var(--border-rule)] disabled:bg-[var(--bg-inset)] disabled:text-[var(--text-muted)]"
                >
                  {running ? "Scoring pipeline..." : "Re-run pipeline scoring"}
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-muted)]">
              <span>
                Run{" "}
                <span className="font-mono-tabular text-[var(--text-ink)]">
                  {overview?.run_id || "loading"}
                </span>
              </span>
              <span>
                Config{" "}
                <span className="font-mono-tabular text-[var(--text-ink)]">
                  {overview?.config_hash || "--"}
                </span>
              </span>
            </div>
          </div>

          {/* Primary Section Switcher */}
          <nav
            aria-label="Diagnostic sections"
            className="inline-flex self-start rounded-[var(--radius-control)] border border-[var(--border-rule)] bg-[var(--bg-inset)] p-0.5 text-xs lg:self-auto"
          >
            {[
              { id: "triage", label: "Triage & Anomalies" },
              { id: "lakehouse", label: "Lakehouse & Query Tuning" },
              { id: "models", label: "Models & Fault Benchmark" },
            ].map((nav) => (
              <button
                key={nav.id}
                type="button"
                onClick={() => setWorkspace(nav.id as WorkspaceView)}
                className={`min-h-[34px] rounded-[2px] px-3 py-1.5 font-medium whitespace-nowrap transition-colors ${
                  workspace === nav.id
                    ? "bg-[var(--bg-surface)] text-[var(--text-ink)] shadow-xs"
                    : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                }`}
              >
                {nav.label}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {error && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-panel)] border border-[var(--status-breach)]/40 bg-[var(--status-breach-soft)] px-4 py-3 text-xs text-[var(--status-breach)]">
            <span>{error}</span>
            <button
              type="button"
              onClick={loadAll}
              className="min-h-[30px] rounded-[var(--radius-control)] border border-[var(--status-breach)]/40 bg-[var(--bg-surface)] px-2.5 py-1 font-medium text-[var(--status-breach)]"
            >
              Retry load
            </button>
          </div>
        )}

        {/* Executive Posture Grid */}
        <section className="grid grid-cols-1 gap-px border border-[var(--border-rule)] bg-[var(--border-rule)] sm:grid-cols-2 lg:grid-cols-4">
          <div className="min-w-0 bg-[var(--bg-surface)] p-4">
            <div className="text-xs font-medium text-[var(--text-muted)]">
              Clustered Events Verified
            </div>
            <div className="font-mono-tabular mt-1.5 text-2xl font-bold tracking-tight text-[var(--text-ink)]">
              {totalEventsProcessed.toLocaleString()}
            </div>
            <div className="mt-1 text-xs text-[var(--text-muted)]">
              {(overview?.data_contracts?.total_rows || 0).toLocaleString()} clickstream and{" "}
              {(lakehouse.gharchive_spark?.total_valid_events || 0).toLocaleString()} GH Archive JSON
            </div>
          </div>

          <div className="min-w-0 bg-[var(--bg-surface)] p-4">
            <div className="text-xs font-medium text-[var(--text-muted)]">
              Funnel Revenue Exposure
            </div>
            <div className="font-mono-tabular mt-1.5 text-2xl font-bold tracking-tight text-[var(--status-breach)]">
              {fmtUsd(totalBusinessRisk)}
            </div>
            <div className="mt-1 text-xs text-[var(--text-muted)]">
              {incidents.filter((i) => !i.is_data_bug).length} checkout drop isolated from{" "}
              {incidents.filter((i) => i.is_data_bug).length} telemetry replay bug
            </div>
          </div>

          <div className="min-w-0 bg-[var(--bg-surface)] p-4">
            <div className="text-xs font-medium text-[var(--text-muted)]">
              Fault-Stress Benchmark (P / R)
            </div>
            <div className="font-mono-tabular mt-1.5 text-2xl font-bold tracking-tight text-[var(--accent-primary)]">
              {((overview?.fault_benchmark?.precision || 0) * 100).toFixed(1)}% /{" "}
              {((overview?.fault_benchmark?.recall || 0) * 100).toFixed(0)}%
            </div>
            <div className="mt-1 text-xs text-[var(--text-muted)]">
              {overview?.fault_benchmark?.mean_time_to_detection_hours ?? "--"}h MTTD at{" "}
              {overview?.fault_benchmark?.false_alarm_rate_per_slice_week?.toFixed(2) ?? "--"} false
              alarms per wk
            </div>
          </div>

          <div className="min-w-0 bg-[var(--bg-surface)] p-4">
            <div className="text-xs font-medium text-[var(--text-muted)]">
              Peak Spark Optimization
            </div>
            <div className="font-mono-tabular mt-1.5 text-2xl font-bold tracking-tight text-[var(--status-healthy)]">
              -{bestSparkGain.toFixed(1)}% runtime
            </div>
            <div className="mt-1 text-xs text-[var(--text-muted)]">
              Hive Parquet pruning plus 8-way key salting
            </div>
          </div>
        </section>

        {workspace === "lakehouse" && (
          <LakehouseView lakehouse={lakehouse} overview={overview} />
        )}

        {workspace === "models" && <ModelsView overview={overview} />}

        {workspace === "triage" && (
          <>
            {/* Primary Incident Investigation Split */}
            <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              {/* Ranked Incident Queue */}
              <div className="min-w-0 space-y-3 lg:col-span-4">
                <div className="flex items-baseline justify-between">
                  <h2 className="heading-balance text-base font-semibold text-[var(--text-ink)]">
                    Ranked Incidents ({incidents.length})
                  </h2>
                  <span className="text-xs text-[var(--text-muted)]">Select to inspect</span>
                </div>

                {incidents.length === 0 ? (
                  <div className="rounded-[var(--radius-panel)] border border-[var(--border-rule)] bg-[var(--bg-surface)] p-5 text-xs text-[var(--text-muted)]">
                    No Benjamini-Hochberg FDR anomalies currently flagged across monitored slices.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {incidents.map((inc) => {
                      const selected = activeIncident?.incident_id === inc.incident_id;
                      const accentBar = inc.is_data_bug
                        ? "border-l-[var(--status-telemetry)]"
                        : "border-l-[var(--status-breach)]";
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
                          style={selected ? { boxShadow: "var(--shadow-focus-card)" } : undefined}
                          className={`hover-surface w-full rounded-[var(--radius-panel)] border border-l-4 p-4 text-left transition-colors ${accentBar} ${
                            selected
                              ? "border-[var(--accent-primary)] bg-[var(--bg-surface)]"
                              : "border-[var(--border-rule)] bg-[var(--bg-surface)]/85"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-mono-tabular font-semibold text-[var(--text-muted)]">
                              {inc.incident_id}
                            </span>
                            <span
                              className={`rounded-[2px] px-2 py-0.5 text-[11px] font-semibold ${
                                inc.is_data_bug
                                  ? "bg-[var(--status-telemetry-soft)] text-[var(--status-telemetry)]"
                                  : "bg-[var(--status-breach-soft)] text-[var(--status-breach)]"
                              }`}
                            >
                              {inc.is_data_bug ? "Upstream telemetry bug" : "Checkout regression"}
                            </span>
                          </div>

                          <div className="heading-balance mt-2 text-sm font-semibold leading-snug text-[var(--text-ink)]">
                            {inc.title}
                          </div>

                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {inc.affected_slices.map((s) => (
                              <span
                                key={s}
                                className="font-mono-tabular rounded-[2px] border border-[var(--border-rule)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]"
                              >
                                {s}
                              </span>
                            ))}
                          </div>

                          <div className="mt-3 flex items-center justify-between border-t border-[var(--bg-inset)] pt-2.5 text-xs">
                            <span className="font-mono-tabular text-[var(--text-muted)]">
                              Onset {inc.onset_timestamp.slice(5, 16)}
                            </span>
                            <span
                              className={`font-mono-tabular font-semibold ${
                                inc.is_data_bug
                                  ? "text-[var(--status-telemetry)]"
                                  : "text-[var(--status-breach)]"
                              }`}
                            >
                              {inc.is_data_bug ? "Distorted " : "At risk "}
                              {fmtUsd(inc.revenue_at_risk_usd)}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Active Playbook Box */}
                {activeIncident && (
                  <div className="rounded-[var(--radius-panel)] border border-[var(--border-rule)] bg-[var(--bg-surface)] p-4">
                    <h3 className="heading-balance text-sm font-semibold text-[var(--text-ink)]">
                      Recommended Engineering Action
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
                      {activeIncident.recommended_action}
                    </p>
                    <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[var(--bg-inset)] pt-3 text-xs">
                      <div>
                        <div className="text-[11px] text-[var(--text-muted)]">Max dup rate</div>
                        <div className="font-mono-tabular font-semibold text-[var(--text-ink)]">
                          {((activeIncident.telemetry_signals.max_duplicate_event_rate || 0) * 100).toFixed(1)}%
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[var(--text-muted)]">Null category</div>
                        <div className="font-mono-tabular font-semibold text-[var(--text-ink)]">
                          {((activeIncident.telemetry_signals.max_missing_category_rate || 0) * 100).toFixed(1)}%
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[var(--text-muted)]">BH-FDR q</div>
                        <div className="font-mono-tabular font-semibold text-[var(--text-ink)]">
                          {activeIncident.min_fdr_q_value.toExponential(1)}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Right Column: Interactive Conformal Instrument + Revenue Bridge */}
              <div className="min-w-0 space-y-6 lg:col-span-8">
                <div className="rounded-[var(--radius-panel)] border border-[var(--border-rule)] bg-[var(--bg-surface)] p-5">
                  <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="heading-balance text-base font-semibold text-[var(--text-ink)]">
                        Hourly Funnel Conversion &amp; Conformal Bounds
                      </h2>
                      <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                        Move pointer across hours or use left/right arrow keys to inspect exact model
                        residuals
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <label htmlFor="slice-select" className="text-xs text-[var(--text-muted)]">
                        Slice
                      </label>
                      <select
                        id="slice-select"
                        value={selectedSlice}
                        onChange={(e) => setSelectedSlice(e.target.value)}
                        className="font-mono-tabular min-h-[34px] rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 text-base text-[var(--text-ink)] sm:text-xs"
                      >
                        {slices.map((s) => (
                          <option key={s.slice_id} value={s.slice_id}>
                            {s.slice_id} {s.fdr_significant ? "(Flagged)" : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <ConformalChart
                    points={points}
                    onsetTimestamp={activeIncident?.onset_timestamp}
                  />
                </div>

                {activeIncident && (
                  <div className="rounded-[var(--radius-panel)] border border-[var(--border-rule)] bg-[var(--bg-surface)] p-5">
                    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <h3 className="heading-balance text-base font-semibold text-[var(--text-ink)]">
                          Revenue Attribution Bridge ({activeIncident.incident_id})
                        </h3>
                        <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                          Shapley-ordered additive decomposition from expected baseline to observed
                          revenue
                        </p>
                      </div>
                      <span className="font-mono-tabular text-xs text-[var(--text-muted)]">
                        Detected {activeIncident.detected_timestamp.slice(5, 16)}
                      </span>
                    </div>
                    <WaterfallBridge waterfall={activeIncident.waterfall} />
                  </div>
                )}
              </div>
            </section>

            {/* Bottom BH-FDR Multiplicity Screening & Contract Gate Ledger */}
            <section className="rounded-[var(--radius-panel)] border border-[var(--border-rule)] bg-[var(--bg-surface)] p-5">
              <div className="mb-4 flex flex-col justify-between gap-3 border-b border-[var(--border-rule)] pb-3 sm:flex-row sm:items-center">
                <div>
                  <h2 className="heading-balance text-base font-semibold text-[var(--text-ink)]">
                    Benjamini-Hochberg FDR Screening Matrix
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                    Click any slice row to load its hourly conformal timeline above
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="search"
                    value={sliceQuery}
                    onChange={(e) => setSliceQuery(e.target.value)}
                    placeholder="Filter slice or brand..."
                    aria-label="Filter slice or brand"
                    className="min-h-[34px] rounded-[var(--radius-control)] border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 text-base text-[var(--text-ink)] placeholder:text-[var(--text-subtle)] sm:text-xs"
                  />

                  <button
                    type="button"
                    onClick={() => setFlaggedOnly((v) => !v)}
                    className={`min-h-[34px] rounded-[var(--radius-control)] border px-2.5 py-1 text-xs font-medium transition-colors ${
                      flaggedOnly
                        ? "border-[var(--status-breach)] bg-[var(--status-breach)] text-white"
                        : "border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                    }`}
                  >
                    Flagged only
                  </button>

                  <div className="inline-flex rounded-[var(--radius-control)] border border-[var(--border-rule)] bg-[var(--bg-inset)] p-0.5 text-xs">
                    {[
                      { id: "slices", label: `Category-Tier (${slices.length})` },
                      { id: "brands", label: `Brands (${brandSlices.length})` },
                      { id: "contracts", label: `Contract Alerts (${telemetryAlerts.length})` },
                    ].map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setScreeningTab(t.id as ScreeningTab)}
                        className={`min-h-[30px] rounded-[2px] px-2.5 py-1 font-medium ${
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
                      <tr className="border-b border-[var(--border-rule)] text-[var(--text-muted)]">
                        <th className="py-2 pr-3 font-medium">Slice</th>
                        <th className="py-2 pr-3 font-medium">Direction</th>
                        <th className="py-2 pr-3 text-right font-medium">CUSUM Max</th>
                        <th className="py-2 pr-3 text-right font-medium">Stouffer Z</th>
                        <th className="py-2 pr-3 text-right font-medium">BH-FDR q</th>
                        <th className="py-2 pr-3 font-medium">Onset UTC</th>
                        <th className="py-2 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredSlices.slice(0, 20).map((s) => (
                        <tr
                          key={s.slice_id}
                          onClick={() => setSelectedSlice(s.slice_id)}
                          className={`hover-surface cursor-pointer border-b border-[var(--bg-inset)] transition-colors ${
                            selectedSlice === s.slice_id ? "bg-[var(--accent-soft)]" : ""
                          }`}
                        >
                          <td className="font-mono-tabular py-2.5 pr-3 font-medium text-[var(--text-ink)]">
                            {s.slice_id}
                          </td>
                          <td className="py-2.5 pr-3 text-[var(--text-muted)]">{s.cusum_direction}</td>
                          <td className="font-mono-tabular py-2.5 pr-3 text-right">
                            {s.cusum_max_stat.toFixed(2)}
                          </td>
                          <td className="font-mono-tabular py-2.5 pr-3 text-right">
                            {s.stouffer_z.toFixed(2)}
                          </td>
                          <td className="font-mono-tabular py-2.5 pr-3 text-right">
                            {s.fdr_q_value.toExponential(2)}
                          </td>
                          <td className="font-mono-tabular py-2.5 pr-3 text-[var(--text-muted)]">
                            {s.cusum_onset_timestamp || "--"}
                          </td>
                          <td className="py-2.5">
                            <span
                              className={`rounded-[2px] px-2 py-0.5 text-[11px] font-semibold ${
                                s.fdr_significant
                                  ? "bg-[var(--status-breach-soft)] text-[var(--status-breach)]"
                                  : "bg-[var(--bg-inset)] text-[var(--text-muted)]"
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
                      <tr className="border-b border-[var(--border-rule)] text-[var(--text-muted)]">
                        <th className="py-2 pr-3 font-medium">Category | Brand | Tier</th>
                        <th className="py-2 pr-3 text-right font-medium">Sessions / Day</th>
                        <th className="py-2 pr-3 text-right font-medium">Baseline Conv</th>
                        <th className="py-2 pr-3 text-right font-medium">Monitor Conv</th>
                        <th className="py-2 pr-3 text-right font-medium">CUSUM</th>
                        <th className="py-2 pr-3 text-right font-medium">BH-FDR q</th>
                        <th className="py-2 font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredBrands.slice(0, 20).map((b) => {
                        const exactSlice = `${b.category_l1}|${b.price_tier}`;
                        const targetSlice =
                          slices.find((sl) => sl.slice_id === exactSlice)?.slice_id ||
                          slices.find((sl) => sl.category_l1 === b.category_l1)?.slice_id ||
                          exactSlice;
                        return (
                          <tr
                            key={b.brand_slice_id}
                            onClick={() => setSelectedSlice(targetSlice)}
                            className="hover-surface cursor-pointer border-b border-[var(--bg-inset)]"
                          >
                            <td className="font-mono-tabular py-2.5 pr-3 font-medium text-[var(--text-ink)]">
                              {b.brand_slice_id}
                            </td>
                            <td className="font-mono-tabular py-2.5 pr-3 text-right">
                              {b.mean_daily_sessions}
                            </td>
                            <td className="font-mono-tabular py-2.5 pr-3 text-right">
                              {(b.baseline_conv_rate * 100).toFixed(2)}%
                            </td>
                            <td className="font-mono-tabular py-2.5 pr-3 text-right">
                              {(b.monitoring_conv_rate * 100).toFixed(2)}%
                            </td>
                            <td className="font-mono-tabular py-2.5 pr-3 text-right">
                              {b.cusum_max_stat.toFixed(2)}
                            </td>
                            <td className="font-mono-tabular py-2.5 pr-3 text-right">
                              {b.fdr_q_value.toExponential(2)}
                            </td>
                            <td className="py-2.5">
                              <span
                                className={`rounded-[2px] px-2 py-0.5 text-[11px] font-semibold ${
                                  b.fdr_significant
                                    ? "bg-[var(--status-breach-soft)] text-[var(--status-breach)]"
                                    : "bg-[var(--bg-inset)] text-[var(--text-muted)]"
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
                      <tr className="border-b border-[var(--border-rule)] text-[var(--text-muted)]">
                        <th className="py-2 pr-3 font-medium">Date</th>
                        <th className="py-2 pr-3 font-medium">Hour UTC</th>
                        <th className="py-2 pr-3 text-right font-medium">Events</th>
                        <th className="py-2 pr-3 text-right font-medium">Duplicate Rate</th>
                        <th className="py-2 pr-3 text-right font-medium">Missing Category</th>
                        <th className="py-2 font-medium">Contract Violations</th>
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
                        telemetryAlerts.slice(0, 20).map((h, idx) => (
                          <tr
                            key={idx}
                            className="border-b border-[var(--bg-inset)] text-[var(--text-ink)]"
                          >
                            <td className="font-mono-tabular py-2.5 pr-3">{h.event_date}</td>
                            <td className="font-mono-tabular py-2.5 pr-3">
                              {String(h.event_hour).padStart(2, "0")}:00
                            </td>
                            <td className="font-mono-tabular py-2.5 pr-3 text-right">
                              {h.total_events.toLocaleString()}
                            </td>
                            <td className="font-mono-tabular py-2.5 pr-3 text-right font-semibold text-[var(--status-telemetry)]">
                              {(h.duplicate_event_rate * 100).toFixed(2)}%
                            </td>
                            <td className="font-mono-tabular py-2.5 pr-3 text-right">
                              {(h.null_category_rate * 100).toFixed(2)}%
                            </td>
                            <td className="font-mono-tabular py-2.5 text-[var(--status-telemetry)]">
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
      </main>
    </div>
  );
}
