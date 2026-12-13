"use client";

import React from "react";
import { fmtUsd, type OverviewData } from "./types";

const DETECTOR_LABELS: Record<string, { title: string; subtitle: string }> = {
  naive_static_2sigma: {
    title: "Naive Static 2-Sigma Rule",
    subtitle: "Unadjusted hourly threshold without multiplicity control",
  },
  uncalibrated_cusum: {
    title: "Uncalibrated Sequential CUSUM",
    subtitle: "Detects shifts quickly but triggers frequent weekday noise",
  },
  conformal_cusum_bh_fdr: {
    title: "Split-Conformal + CUSUM + BH-FDR",
    subtitle: "Conformal residual normalization paired with slice-level FDR",
  },
};

export function ModelsView({ overview }: { overview: OverviewData | null }) {
  const detectors = Object.entries(overview?.detector_comparison || {});
  const models = overview?.model_benchmarks || [];
  const drift = overview?.drift_summary;
  const runs = overview?.recent_runs || [];

  return (
    <div className="space-y-6">
      {/* Detector Benchmark Stress Suite */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="border border-[#DDE2EA] bg-white p-5 lg:col-span-7">
          <div className="mb-4 border-b border-[#DDE2EA] pb-3">
            <h2 className="text-base font-semibold text-[#11161E]">
              15-Scenario Fault-Injection Detector Comparison
            </h2>
            <p className="mt-0.5 text-xs text-[#525E70]">
              Evaluated across localized checkout drops, duplicate replay bugs, and flash-sale surges
            </p>
          </div>

          <div className="space-y-4">
            {detectors.map(([key, stats]) => {
              const meta = DETECTOR_LABELS[key] || { title: key, subtitle: "" };
              const isPrimary = key === "conformal_cusum_bh_fdr";
              return (
                <div
                  key={key}
                  className={`border p-4 ${
                    isPrimary
                      ? "border-[#1E40AF] bg-[#1E40AF]/[0.03]"
                      : "border-[#DDE2EA] bg-[#F8FAFC]"
                  }`}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-[#11161E]">{meta.title}</div>
                      <div className="text-xs text-[#525E70]">{meta.subtitle}</div>
                    </div>
                    <div className="font-mono-tabular text-xs font-semibold text-[#11161E]">
                      F1 {(stats.f1_score * 100).toFixed(1)}%
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                    <div>
                      <div className="text-[#525E70]">Precision</div>
                      <div
                        className={`font-mono-tabular mt-0.5 text-sm font-semibold ${
                          isPrimary ? "text-[#1E40AF]" : "text-[#11161E]"
                        }`}
                      >
                        {(stats.precision * 100).toFixed(1)}%
                      </div>
                    </div>
                    <div>
                      <div className="text-[#525E70]">Recall</div>
                      <div className="font-mono-tabular mt-0.5 text-sm font-semibold text-[#11161E]">
                        {(stats.recall * 100).toFixed(1)}%
                      </div>
                    </div>
                    <div>
                      <div className="text-[#525E70]">False alarms / wk</div>
                      <div
                        className={`font-mono-tabular mt-0.5 text-sm font-semibold ${
                          stats.false_alarm_rate_per_slice_week > 0.5
                            ? "text-[#BE123C]"
                            : "text-[#047857]"
                        }`}
                      >
                        {stats.false_alarm_rate_per_slice_week.toFixed(2)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#525E70]">Mean MTTD</div>
                      <div className="font-mono-tabular mt-0.5 text-sm font-semibold text-[#11161E]">
                        {stats.mean_time_to_detection_hours.toFixed(1)}h
                      </div>
                    </div>
                  </div>

                  {/* Precision & Recall Bars */}
                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <div className="h-1.5 w-full bg-[#DDE2EA]">
                      <div
                        className={isPrimary ? "h-full bg-[#1E40AF]" : "h-full bg-[#788496]"}
                        style={{ width: `${stats.precision * 100}%` }}
                      />
                    </div>
                    <div className="h-1.5 w-full bg-[#DDE2EA]">
                      <div
                        className={isPrimary ? "h-full bg-[#047857]" : "h-full bg-[#788496]"}
                        style={{ width: `${stats.recall * 100}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Baseline Models + Calibration Drift */}
        <div className="space-y-6 lg:col-span-5">
          <div className="border border-[#DDE2EA] bg-white p-5">
            <div className="mb-3 border-b border-[#DDE2EA] pb-3">
              <h2 className="text-base font-semibold text-[#11161E]">
                Walk-Forward Baseline Models
              </h2>
              <p className="mt-0.5 text-xs text-[#525E70]">
                90% target split-conformal coverage out-of-sample across price tiers
              </p>
            </div>

            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#DDE2EA] text-[#525E70]">
                  <th className="py-2 pr-2 font-medium">Target</th>
                  <th className="py-2 pr-2 font-medium">Model</th>
                  <th className="py-2 pr-2 text-right font-medium">RMSE</th>
                  <th className="py-2 text-right font-medium">90% Cov</th>
                </tr>
              </thead>
              <tbody>
                {models.map((m, i) => (
                  <tr key={i} className="border-b border-[#EEF1F5] text-[#11161E]">
                    <td className="font-mono-tabular py-2.5 pr-2 text-[11px]">{m.target}</td>
                    <td className="py-2.5 pr-2 font-medium">{m.model_name}</td>
                    <td className="font-mono-tabular py-2.5 pr-2 text-right">
                      {m.rmse.toFixed(4)}
                    </td>
                    <td className="font-mono-tabular py-2.5 text-right font-semibold text-[#047857]">
                      {(m.conformal_coverage_90 * 100).toFixed(1)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="border border-[#DDE2EA] bg-white p-5">
            <h2 className="text-base font-semibold text-[#11161E]">Residual Drift Telemetry</h2>
            <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
              <div className="border border-[#DDE2EA] bg-[#F8FAFC] p-3">
                <div className="text-[#525E70]">Train cutoff</div>
                <div className="font-mono-tabular mt-1 font-semibold text-[#11161E]">
                  {drift?.train_end_date || "--"}
                </div>
              </div>
              <div className="border border-[#DDE2EA] bg-[#F8FAFC] p-3">
                <div className="text-[#525E70]">Calibration cutoff</div>
                <div className="font-mono-tabular mt-1 font-semibold text-[#11161E]">
                  {drift?.calibration_end_date || "--"}
                </div>
              </div>
              <div className="border border-[#DDE2EA] bg-[#F8FAFC] p-3">
                <div className="text-[#525E70]">Monitoring z mean</div>
                <div className="font-mono-tabular mt-1 font-semibold text-[#11161E]">
                  {drift?.monitoring_z_mean !== undefined ? drift.monitoring_z_mean.toFixed(4) : "--"}
                </div>
              </div>
              <div className="border border-[#DDE2EA] bg-[#F8FAFC] p-3">
                <div className="text-[#525E70]">Monitoring z std</div>
                <div className="font-mono-tabular mt-1 font-semibold text-[#11161E]">
                  {drift?.monitoring_z_std !== undefined ? drift.monitoring_z_std.toFixed(4) : "--"}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Pipeline Run Audit History */}
      {runs.length > 0 && (
        <div className="border border-[#DDE2EA] bg-white p-5">
          <div className="mb-3 border-b border-[#DDE2EA] pb-3">
            <h2 className="text-base font-semibold text-[#11161E]">Automated Scoring Run Ledger</h2>
            <p className="mt-0.5 text-xs text-[#525E70]">
              Reproducible pipeline executions persisted to DuckDB with config hashes
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#DDE2EA] text-[#525E70]">
                  <th className="py-2 pr-4 font-medium">Run ID</th>
                  <th className="py-2 pr-4 font-medium">Config Hash</th>
                  <th className="py-2 pr-4 text-right font-medium">Rows Scored</th>
                  <th className="py-2 pr-4 text-right font-medium">Mon z Mean</th>
                  <th className="py-2 pr-4 text-right font-medium">Incidents</th>
                  <th className="py-2 text-right font-medium">Exposure</th>
                </tr>
              </thead>
              <tbody>
                {runs.slice(0, 8).map((r) => (
                  <tr key={r.run_id} className="border-b border-[#EEF1F5] text-[#11161E]">
                    <td className="font-mono-tabular py-2 pr-4 font-medium">{r.run_id}</td>
                    <td className="font-mono-tabular py-2 pr-4 text-[#525E70]">{r.config_hash}</td>
                    <td className="font-mono-tabular py-2 pr-4 text-right">
                      {r.monitoring_rows.toLocaleString()}
                    </td>
                    <td className="font-mono-tabular py-2 pr-4 text-right">
                      {r.monitoring_z_mean.toFixed(4)}
                    </td>
                    <td className="font-mono-tabular py-2 pr-4 text-right">{r.incidents_flagged}</td>
                    <td className="font-mono-tabular py-2 text-right font-semibold">
                      {fmtUsd(r.total_revenue_at_risk_usd)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
