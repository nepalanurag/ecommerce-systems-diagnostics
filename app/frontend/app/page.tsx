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

  return (
    <div className="min-h-screen bg-[#F5F6F8] text-[#11161E]">
      {/* Top Diagnostic Rail */}
      <header className="sticky top-0 z-20 border-b border-[#DDE2EA] bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-7xl flex-col justify-between gap-3 px-4 py-3.5 sm:px-6 lg:flex-row lg:items-center">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-lg font-bold tracking-tight text-[#11161E]">
                Funnel &amp; Systems-Change Diagnostics
              </h1>
              <span
                className={`inline-flex items-center gap-1.5 border px-2 py-0.5 text-[11px] font-medium ${
                  overview?.data_contracts?.passed
                    ? "border-[#047857]/30 bg-[#047857]/[0.06] text-[#047857]"
                    : "border-[#B45309]/30 bg-[#B45309]/[0.06] text-[#B45309]"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    overview?.data_contracts?.passed ? "bg-[#047857]" : "bg-[#B45309]"
                  }`}
                />
                {overview?.data_contracts?.passed ? "Contracts healthy" : "Inspect contracts"}
              </span>
              {staticMode ? (
                <span className="border border-[#DDE2EA] bg-[#EEF1F5] px-2 py-0.5 text-[11px] font-medium text-[#525E70]">
                  Edge snapshot
                </span>
              ) : (
                <button
                  type="button"
                  onClick={handleRerun}
                  disabled={running}
                  className="border border-[#1E40AF] bg-[#1E40AF] px-2.5 py-0.5 text-[11px] font-medium text-white transition-colors hover:bg-[#1E3A8A] disabled:opacity-50"
                >
                  {running ? "Scoring pipeline..." : "Re-run pipeline scoring"}
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#525E70]">
              <span>
                Run{" "}
                <span className="font-mono-tabular text-[#11161E]">
                  {overview?.run_id || "loading"}
                </span>
              </span>
              <span>
                Config{" "}
                <span className="font-mono-tabular text-[#11161E]">
                  {overview?.config_hash || "--"}
                </span>
              </span>
            </div>
          </div>

          {/* Primary Workspace Navigation */}
          <nav
            aria-label="Diagnostic sections"
            className="inline-flex self-start border border-[#DDE2EA] bg-[#EEF1F5] p-0.5 text-xs lg:self-auto"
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
                className={`px-3 py-1.5 font-medium transition-colors ${
                  workspace === nav.id
                    ? "bg-white text-[#11161E] shadow-xs"
                    : "text-[#525E70] hover:text-[#11161E]"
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
          <div className="flex flex-wrap items-center justify-between gap-2 border border-[#BE123C]/40 bg-[#BE123C]/[0.06] px-4 py-3 text-xs text-[#BE123C]">
            <span>{error}</span>
            <button
              type="button"
              onClick={loadAll}
              className="border border-[#BE123C]/40 bg-white px-2.5 py-1 font-medium text-[#BE123C]"
            >
              Retry load
            </button>
          </div>
        )}

        {/* Architectural Executive Posture Grid */}
        <section className="grid grid-cols-1 gap-px border border-[#DDE2EA] bg-[#DDE2EA] sm:grid-cols-2 lg:grid-cols-4">
          <div className="bg-white p-4">
            <div className="text-xs font-medium text-[#525E70]">Clustered Events Verified</div>
            <div className="font-mono-tabular mt-1.5 text-2xl font-bold tracking-tight text-[#11161E]">
              {totalEventsProcessed.toLocaleString()}
            </div>
            <div className="mt-1 text-xs text-[#525E70]">
              {(overview?.data_contracts?.total_rows || 0).toLocaleString()} clickstream and{" "}
              {(lakehouse.gharchive_spark?.total_valid_events || 0).toLocaleString()} GH Archive JSON
            </div>
          </div>

          <div className="bg-white p-4">
            <div className="text-xs font-medium text-[#525E70]">Funnel Revenue Exposure</div>
            <div className="font-mono-tabular mt-1.5 text-2xl font-bold tracking-tight text-[#BE123C]">
              {fmtUsd(totalBusinessRisk)}
            </div>
            <div className="mt-1 text-xs text-[#525E70]">
              {incidents.filter((i) => !i.is_data_bug).length} checkout drop isolated from{" "}
              {incidents.filter((i) => i.is_data_bug).length} telemetry replay bug
            </div>
          </div>

          <div className="bg-white p-4">
            <div className="text-xs font-medium text-[#525E70]">Fault-Stress Benchmark (P / R)</div>
            <div className="font-mono-tabular mt-1.5 text-2xl font-bold tracking-tight text-[#1E40AF]">
              {((overview?.fault_benchmark?.precision || 0) * 100).toFixed(1)}% /{" "}
              {((overview?.fault_benchmark?.recall || 0) * 100).toFixed(0)}%
            </div>
            <div className="mt-1 text-xs text-[#525E70]">
              {overview?.fault_benchmark?.mean_time_to_detection_hours ?? "--"}h MTTD at{" "}
              {overview?.fault_benchmark?.false_alarm_rate_per_slice_week?.toFixed(2) ?? "--"} false alarms per wk
            </div>
          </div>

          <div className="bg-white p-4">
            <div className="text-xs font-medium text-[#525E70]">Peak Spark Optimization</div>
            <div className="font-mono-tabular mt-1.5 text-2xl font-bold tracking-tight text-[#047857]">
              -{bestSparkGain.toFixed(1)}% runtime
            </div>
            <div className="mt-1 text-xs text-[#525E70]">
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
              <div className="space-y-3 lg:col-span-4">
                <div className="flex items-baseline justify-between">
                  <h2 className="text-base font-semibold text-[#11161E]">
                    Ranked Incidents ({incidents.length})
                  </h2>
                  <span className="text-xs text-[#525E70]">Select to inspect</span>
                </div>

                {incidents.length === 0 ? (
                  <div className="border border-[#DDE2EA] bg-white p-5 text-xs text-[#525E70]">
                    No Benjamini-Hochberg FDR anomalies currently flagged across monitored slices.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {incidents.map((inc) => {
                      const selected = activeIncident?.incident_id === inc.incident_id;
                      const accentBar = inc.is_data_bug
                        ? "border-l-[#B45309]"
                        : "border-l-[#BE123C]";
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
                              slices.find((sl) => sl.category_l1 === inc.affected_slices[0]?.split("|")[0])
                                ?.slice_id;
                            if (validSlice) setSelectedSlice(validSlice);
                          }}
                          className={`w-full border border-l-4 p-4 text-left transition-colors ${accentBar} ${
                            selected
                              ? "border-[#1E40AF] bg-white shadow-xs"
                              : "border-[#DDE2EA] bg-white/80 hover:bg-white"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-mono-tabular font-semibold text-[#525E70]">
                              {inc.incident_id}
                            </span>
                            <span
                              className={`px-2 py-0.5 text-[11px] font-semibold ${
                                inc.is_data_bug
                                  ? "bg-[#B45309]/10 text-[#B45309]"
                                  : "bg-[#BE123C]/10 text-[#BE123C]"
                              }`}
                            >
                              {inc.is_data_bug ? "Upstream telemetry bug" : "Checkout regression"}
                            </span>
                          </div>

                          <div className="mt-2 text-sm font-semibold leading-snug text-[#11161E]">
                            {inc.title}
                          </div>

                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {inc.affected_slices.map((s) => (
                              <span
                                key={s}
                                className="font-mono-tabular border border-[#DDE2EA] bg-[#F5F6F8] px-1.5 py-0.5 text-[11px] text-[#525E70]"
                              >
                                {s}
                              </span>
                            ))}
                          </div>

                          <div className="mt-3 flex items-center justify-between border-t border-[#EEF1F5] pt-2.5 text-xs">
                            <span className="font-mono-tabular text-[#525E70]">
                              Onset {inc.onset_timestamp.slice(5, 16)}
                            </span>
                            <span
                              className={`font-mono-tabular font-semibold ${
                                inc.is_data_bug ? "text-[#B45309]" : "text-[#BE123C]"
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
                  <div className="border border-[#DDE2EA] bg-white p-4">
                    <h3 className="text-sm font-semibold text-[#11161E]">
                      Recommended Engineering Action
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-[#525E70]">
                      {activeIncident.recommended_action}
                    </p>
                    <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[#EEF1F5] pt-3 text-xs">
                      <div>
                        <div className="text-[11px] text-[#525E70]">Max dup rate</div>
                        <div className="font-mono-tabular font-semibold text-[#11161E]">
                          {((activeIncident.telemetry_signals.max_duplicate_event_rate || 0) * 100).toFixed(1)}%
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#525E70]">Null category</div>
                        <div className="font-mono-tabular font-semibold text-[#11161E]">
                          {((activeIncident.telemetry_signals.max_missing_category_rate || 0) * 100).toFixed(1)}%
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#525E70]">BH-FDR q</div>
                        <div className="font-mono-tabular font-semibold text-[#11161E]">
                          {activeIncident.min_fdr_q_value.toExponential(1)}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Right Column: Interactive Conformal Instrument + Revenue Bridge */}
              <div className="space-y-6 lg:col-span-8">
                <div className="border border-[#DDE2EA] bg-white p-5">
                  <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="text-base font-semibold text-[#11161E]">
                        Hourly Funnel Conversion &amp; Conformal Bounds
                      </h2>
                      <p className="mt-0.5 text-xs text-[#525E70]">
                        Move pointer across hours or use left/right arrow keys to inspect exact model residuals
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <label htmlFor="slice-select" className="text-xs text-[#525E70]">
                        Slice
                      </label>
                      <select
                        id="slice-select"
                        value={selectedSlice}
                        onChange={(e) => setSelectedSlice(e.target.value)}
                        className="font-mono-tabular border border-[#C6CFDC] bg-white px-2.5 py-1.5 text-xs text-[#11161E]"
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
                  <div className="border border-[#DDE2EA] bg-white p-5">
                    <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <h3 className="text-base font-semibold text-[#11161E]">
                          Revenue Attribution Bridge ({activeIncident.incident_id})
                        </h3>
                        <p className="mt-0.5 text-xs text-[#525E70]">
                          Shapley-ordered additive decomposition from expected baseline to observed revenue
                        </p>
                      </div>
                      <span className="font-mono-tabular text-xs text-[#525E70]">
                        Detected {activeIncident.detected_timestamp.slice(5, 16)}
                      </span>
                    </div>
                    <WaterfallBridge waterfall={activeIncident.waterfall} />
                  </div>
                )}
              </div>
            </section>

            {/* Bottom BH-FDR Multiplicity Screening & Contract Gate Ledger */}
            <section className="border border-[#DDE2EA] bg-white p-5">
              <div className="mb-4 flex flex-col justify-between gap-3 border-b border-[#DDE2EA] pb-3 sm:flex-row sm:items-center">
                <div>
                  <h2 className="text-base font-semibold text-[#11161E]">
                    Benjamini-Hochberg FDR Screening Matrix
                  </h2>
                  <p className="mt-0.5 text-xs text-[#525E70]">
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
                    className="border border-[#C6CFDC] bg-white px-2.5 py-1 text-xs text-[#11161E] placeholder:text-[#788496]"
                  />

                  <button
                    type="button"
                    onClick={() => setFlaggedOnly((v) => !v)}
                    className={`border px-2.5 py-1 text-xs font-medium transition-colors ${
                      flaggedOnly
                        ? "border-[#BE123C] bg-[#BE123C] text-white"
                        : "border-[#C6CFDC] bg-white text-[#525E70] hover:text-[#11161E]"
                    }`}
                  >
                    Flagged only
                  </button>

                  <div className="inline-flex border border-[#DDE2EA] bg-[#EEF1F5] p-0.5 text-xs">
                    {[
                      { id: "slices", label: `Category-Tier (${slices.length})` },
                      { id: "brands", label: `Brands (${brandSlices.length})` },
                      { id: "contracts", label: `Contract Alerts (${telemetryAlerts.length})` },
                    ].map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setScreeningTab(t.id as ScreeningTab)}
                        className={`px-2.5 py-1 font-medium ${
                          screeningTab === t.id
                            ? "bg-white text-[#11161E] shadow-xs"
                            : "text-[#525E70] hover:text-[#11161E]"
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                {screeningTab === "slices" && (
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[#DDE2EA] text-[#525E70]">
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
                          className={`cursor-pointer border-b border-[#EEF1F5] transition-colors ${
                            selectedSlice === s.slice_id
                              ? "bg-[#1E40AF]/[0.06]"
                              : "hover:bg-[#F5F6F8]"
                          }`}
                        >
                          <td className="font-mono-tabular py-2.5 pr-3 font-medium text-[#11161E]">
                            {s.slice_id}
                          </td>
                          <td className="py-2.5 pr-3 text-[#525E70]">{s.cusum_direction}</td>
                          <td className="font-mono-tabular py-2.5 pr-3 text-right">
                            {s.cusum_max_stat.toFixed(2)}
                          </td>
                          <td className="font-mono-tabular py-2.5 pr-3 text-right">
                            {s.stouffer_z.toFixed(2)}
                          </td>
                          <td className="font-mono-tabular py-2.5 pr-3 text-right">
                            {s.fdr_q_value.toExponential(2)}
                          </td>
                          <td className="font-mono-tabular py-2.5 pr-3 text-[#525E70]">
                            {s.cusum_onset_timestamp || "--"}
                          </td>
                          <td className="py-2.5">
                            <span
                              className={`px-2 py-0.5 text-[11px] font-semibold ${
                                s.fdr_significant
                                  ? "bg-[#BE123C]/10 text-[#BE123C]"
                                  : "bg-[#EEF1F5] text-[#525E70]"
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
                      <tr className="border-b border-[#DDE2EA] text-[#525E70]">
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
                            className="cursor-pointer border-b border-[#EEF1F5] hover:bg-[#F5F6F8]"
                          >
                          <td className="font-mono-tabular py-2.5 pr-3 font-medium text-[#11161E]">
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
                                className={`px-2 py-0.5 text-[11px] font-semibold ${
                                  b.fdr_significant
                                    ? "bg-[#BE123C]/10 text-[#BE123C]"
                                    : "bg-[#EEF1F5] text-[#525E70]"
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
                      <tr className="border-b border-[#DDE2EA] text-[#525E70]">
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
                          <td colSpan={6} className="py-6 text-center text-[#525E70]">
                            All hourly clickstream schema and duplicate-rate contracts passed.
                          </td>
                        </tr>
                      ) : (
                        telemetryAlerts.slice(0, 20).map((h, idx) => (
                          <tr key={idx} className="border-b border-[#EEF1F5] text-[#11161E]">
                            <td className="font-mono-tabular py-2.5 pr-3">{h.event_date}</td>
                            <td className="font-mono-tabular py-2.5 pr-3">
                              {String(h.event_hour).padStart(2, "0")}:00
                            </td>
                            <td className="font-mono-tabular py-2.5 pr-3 text-right">
                              {h.total_events.toLocaleString()}
                            </td>
                            <td className="font-mono-tabular py-2.5 pr-3 text-right font-semibold text-[#B45309]">
                              {(h.duplicate_event_rate * 100).toFixed(2)}%
                            </td>
                            <td className="font-mono-tabular py-2.5 pr-3 text-right">
                              {(h.null_category_rate * 100).toFixed(2)}%
                            </td>
                            <td className="font-mono-tabular py-2.5 text-[#B45309]">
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
