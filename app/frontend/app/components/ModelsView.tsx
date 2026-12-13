"use client";

import React from "react";
import { fmtUsd, type OverviewData } from "./types";

const DETECTOR_LABELS: Record<string, { title: string; subtitle: string }> = {
  naive_static_2sigma: {
    title: "Naive 2-Sigma Rule",
    subtitle: "Fixed threshold without seasonality or multiplicity adjustment",
  },
  uncalibrated_cusum: {
    title: "Uncalibrated CUSUM",
    subtitle: "Catches regressions quickly but triggers frequent weekend false positives",
  },
  conformal_cusum_bh_fdr: {
    title: "Split-Conformal + CUSUM + BH-FDR",
    subtitle: "Residual normalization combined with false-discovery-rate screening",
  },
};

export function ModelsView({ overview }: { overview: OverviewData | null }) {
  const detectors = Object.entries(overview?.detector_comparison || {});
  const models = overview?.model_benchmarks || [];
  const drift = overview?.drift_summary;
  const runs = overview?.recent_runs || [];

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="studio-card min-w-0 p-6 lg:col-span-7">
          <div className="mb-5">
            <h2 className="text-base font-semibold text-[var(--text-ink)]">
              Fault-injection detector comparison
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              Tested across 15 simulated incidents including checkout drops and replay bursts
            </p>
          </div>

          <div className="space-y-4">
            {detectors.map(([key, stats]) => {
              const meta = DETECTOR_LABELS[key] || { title: key, subtitle: "" };
              const isPrimary = key === "conformal_cusum_bh_fdr";
              return (
                <div
                  key={key}
                  className={`rounded-xl p-4 ${
                    isPrimary
                      ? "bg-[var(--accent-soft)] ring-1 ring-[var(--accent-primary)]/30"
                      : "bg-[var(--bg-subtle)]/70"
                  }`}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold text-[var(--text-ink)]">{meta.title}</div>
                      <div className="text-xs text-[var(--text-muted)]">{meta.subtitle}</div>
                    </div>
                    <div className="font-mono-tabular text-xs font-semibold text-[var(--text-ink)]">
                      F1 {(stats.f1_score * 100).toFixed(1)}%
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
                    <div>
                      <div className="text-[var(--text-subtle)]">Precision</div>
                      <div
                        className={`font-mono-tabular mt-0.5 text-sm font-semibold ${
                          isPrimary ? "text-[var(--accent-primary)]" : "text-[var(--text-ink)]"
                        }`}
                      >
                        {(stats.precision * 100).toFixed(1)}%
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--text-subtle)]">Recall</div>
                      <div className="font-mono-tabular mt-0.5 text-sm font-semibold text-[var(--text-ink)]">
                        {(stats.recall * 100).toFixed(1)}%
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--text-subtle)]">False alarms / wk</div>
                      <div
                        className={`font-mono-tabular mt-0.5 text-sm font-semibold ${
                          stats.false_alarm_rate_per_slice_week > 0.5
                            ? "text-[var(--status-breach)]"
                            : "text-[var(--status-healthy)]"
                        }`}
                      >
                        {stats.false_alarm_rate_per_slice_week.toFixed(2)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--text-subtle)]">Mean MTTD</div>
                      <div className="font-mono-tabular mt-0.5 text-sm font-semibold text-[var(--text-ink)]">
                        {stats.mean_time_to_detection_hours.toFixed(1)}h
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="min-w-0 space-y-6 lg:col-span-5">
          <div className="studio-card p-6">
            <div className="mb-4">
              <h2 className="text-base font-semibold text-[var(--text-ink)]">
                Baseline model calibration
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                Out-of-sample walk-forward RMSE and 90% conformal coverage
              </p>
            </div>

            <div className="scroll-contain overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-[var(--text-subtle)]">
                    <th className="py-2.5 pr-2 font-medium">Target</th>
                    <th className="py-2.5 pr-2 font-medium">Model</th>
                    <th className="py-2.5 pr-2 text-right font-medium">RMSE</th>
                    <th className="py-2.5 text-right font-medium">90% Cov</th>
                  </tr>
                </thead>
                <tbody>
                  {models.map((m, i) => (
                    <tr key={i} className="border-b border-[var(--border-hairline)]">
                      <td className="font-mono-tabular py-3 pr-2 text-[11px]">{m.target}</td>
                      <td className="py-3 pr-2 font-medium text-[var(--text-ink)]">
                        {m.model_name}
                      </td>
                      <td className="font-mono-tabular py-3 pr-2 text-right">
                        {m.rmse.toFixed(4)}
                      </td>
                      <td className="font-mono-tabular py-3 text-right font-semibold text-[var(--status-healthy)]">
                        {(m.conformal_coverage_90 * 100).toFixed(1)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="studio-card p-6">
            <h2 className="text-base font-semibold text-[var(--text-ink)]">Residual drift</h2>
            <div className="mt-4 grid grid-cols-2 gap-4 text-xs">
              <div className="rounded-xl bg-[var(--bg-subtle)]/70 p-3.5">
                <div className="text-[var(--text-subtle)]">Train cutoff</div>
                <div className="font-mono-tabular mt-1 font-semibold text-[var(--text-ink)]">
                  {drift?.train_end_date || "--"}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--bg-subtle)]/70 p-3.5">
                <div className="text-[var(--text-subtle)]">Calibration cutoff</div>
                <div className="font-mono-tabular mt-1 font-semibold text-[var(--text-ink)]">
                  {drift?.calibration_end_date || "--"}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--bg-subtle)]/70 p-3.5">
                <div className="text-[var(--text-subtle)]">Monitoring z mean</div>
                <div className="font-mono-tabular mt-1 font-semibold text-[var(--text-ink)]">
                  {drift?.monitoring_z_mean !== undefined
                    ? drift.monitoring_z_mean.toFixed(4)
                    : "--"}
                </div>
              </div>
              <div className="rounded-xl bg-[var(--bg-subtle)]/70 p-3.5">
                <div className="text-[var(--text-subtle)]">Monitoring z std</div>
                <div className="font-mono-tabular mt-1 font-semibold text-[var(--text-ink)]">
                  {drift?.monitoring_z_std !== undefined
                    ? drift.monitoring_z_std.toFixed(4)
                    : "--"}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {runs.length > 0 && (
        <div className="studio-card p-6">
          <div className="mb-4">
            <h2 className="text-base font-semibold text-[var(--text-ink)]">Scoring run history</h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              Reproducible pipeline executions persisted with config hashes
            </p>
          </div>
          <div className="scroll-contain overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[var(--text-subtle)]">
                  <th className="py-2.5 pr-4 font-medium">Run ID</th>
                  <th className="py-2.5 pr-4 font-medium">Config hash</th>
                  <th className="py-2.5 pr-4 text-right font-medium">Scored rows</th>
                  <th className="py-2.5 pr-4 text-right font-medium">Mon z mean</th>
                  <th className="py-2.5 pr-4 text-right font-medium">Incidents</th>
                  <th className="py-2.5 text-right font-medium">Exposure</th>
                </tr>
              </thead>
              <tbody>
                {runs.slice(0, 8).map((r) => (
                  <tr key={r.run_id} className="border-b border-[var(--border-hairline)]">
                    <td className="font-mono-tabular py-3 pr-4 font-medium">{r.run_id}</td>
                    <td className="font-mono-tabular py-3 pr-4 text-[var(--text-subtle)]">
                      {r.config_hash}
                    </td>
                    <td className="font-mono-tabular py-3 pr-4 text-right">
                      {r.monitoring_rows.toLocaleString()}
                    </td>
                    <td className="font-mono-tabular py-3 pr-4 text-right">
                      {r.monitoring_z_mean.toFixed(4)}
                    </td>
                    <td className="font-mono-tabular py-3 pr-4 text-right">
                      {r.incidents_flagged}
                    </td>
                    <td className="font-mono-tabular py-3 text-right font-semibold">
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
