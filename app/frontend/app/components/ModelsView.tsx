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
        <div className="min-w-0 rounded-[var(--radius-panel)] border border-[var(--border-rule)] bg-[var(--bg-surface)] p-5 lg:col-span-7">
          <div className="mb-4 border-b border-[var(--border-rule)] pb-3">
            <h2 className="heading-balance text-base font-semibold text-[var(--text-ink)]">
              15-Scenario Fault-Injection Detector Comparison
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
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
                  className={`rounded-[var(--radius-control)] border p-4 ${
                    isPrimary
                      ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]"
                      : "border-[var(--border-rule)] bg-[var(--bg-row-hover)]"
                  }`}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[var(--text-ink)]">{meta.title}</div>
                      <div className="text-xs text-[var(--text-muted)]">{meta.subtitle}</div>
                    </div>
                    <div className="font-mono-tabular text-xs font-semibold text-[var(--text-ink)]">
                      F1 {(stats.f1_score * 100).toFixed(1)}%
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                    <div>
                      <div className="text-[var(--text-muted)]">Precision</div>
                      <div
                        className={`font-mono-tabular mt-0.5 text-sm font-semibold ${
                          isPrimary ? "text-[var(--accent-primary)]" : "text-[var(--text-ink)]"
                        }`}
                      >
                        {(stats.precision * 100).toFixed(1)}%
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--text-muted)]">Recall</div>
                      <div className="font-mono-tabular mt-0.5 text-sm font-semibold text-[var(--text-ink)]">
                        {(stats.recall * 100).toFixed(1)}%
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--text-muted)]">False alarms / wk</div>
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
                      <div className="text-[var(--text-muted)]">Mean MTTD</div>
                      <div className="font-mono-tabular mt-0.5 text-sm font-semibold text-[var(--text-ink)]">
                        {stats.mean_time_to_detection_hours.toFixed(1)}h
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-3">
                    <div className="h-1.5 w-full bg-[var(--border-rule)]">
                      <div
                        className={
                          isPrimary
                            ? "h-full bg-[var(--accent-primary)]"
                            : "h-full bg-[var(--text-subtle)]"
                        }
                        style={{ width: `${stats.precision * 100}%` }}
                      />
                    </div>
                    <div className="h-1.5 w-full bg-[var(--border-rule)]">
                      <div
                        className={
                          isPrimary
                            ? "h-full bg-[var(--status-healthy)]"
                            : "h-full bg-[var(--text-subtle)]"
                        }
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
        <div className="min-w-0 space-y-6 lg:col-span-5">
          <div className="rounded-[var(--radius-panel)] border border-[var(--border-rule)] bg-[var(--bg-surface)] p-5">
            <div className="mb-3 border-b border-[var(--border-rule)] pb-3">
              <h2 className="heading-balance text-base font-semibold text-[var(--text-ink)]">
                Walk-Forward Baseline Models
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                90% target split-conformal coverage out-of-sample across price tiers
              </p>
            </div>

            <div className="scroll-contain overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-rule)] text-[var(--text-muted)]">
                    <th className="py-2 pr-2 font-medium">Target</th>
                    <th className="py-2 pr-2 font-medium">Model</th>
                    <th className="py-2 pr-2 text-right font-medium">RMSE</th>
                    <th className="py-2 text-right font-medium">90% Cov</th>
                  </tr>
                </thead>
                <tbody>
                  {models.map((m, i) => (
                    <tr key={i} className="border-b border-[var(--bg-inset)] text-[var(--text-ink)]">
                      <td className="font-mono-tabular py-2.5 pr-2 text-[11px]">{m.target}</td>
                      <td className="py-2.5 pr-2 font-medium">{m.model_name}</td>
                      <td className="font-mono-tabular py-2.5 pr-2 text-right">
                        {m.rmse.toFixed(4)}
                      </td>
                      <td className="font-mono-tabular py-2.5 text-right font-semibold text-[var(--status-healthy)]">
                        {(m.conformal_coverage_90 * 100).toFixed(1)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-[var(--radius-panel)] border border-[var(--border-rule)] bg-[var(--bg-surface)] p-5">
            <h2 className="heading-balance text-base font-semibold text-[var(--text-ink)]">
              Residual Drift Telemetry
            </h2>
            <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-[var(--radius-control)] border border-[var(--border-rule)] bg-[var(--bg-row-hover)] p-3">
                <div className="text-[var(--text-muted)]">Train cutoff</div>
                <div className="font-mono-tabular mt-1 font-semibold text-[var(--text-ink)]">
                  {drift?.train_end_date || "--"}
                </div>
              </div>
              <div className="rounded-[var(--radius-control)] border border-[var(--border-rule)] bg-[var(--bg-row-hover)] p-3">
                <div className="text-[var(--text-muted)]">Calibration cutoff</div>
                <div className="font-mono-tabular mt-1 font-semibold text-[var(--text-ink)]">
                  {drift?.calibration_end_date || "--"}
                </div>
              </div>
              <div className="rounded-[var(--radius-control)] border border-[var(--border-rule)] bg-[var(--bg-row-hover)] p-3">
                <div className="text-[var(--text-muted)]">Monitoring z mean</div>
                <div className="font-mono-tabular mt-1 font-semibold text-[var(--text-ink)]">
                  {drift?.monitoring_z_mean !== undefined
                    ? drift.monitoring_z_mean.toFixed(4)
                    : "--"}
                </div>
              </div>
              <div className="rounded-[var(--radius-control)] border border-[var(--border-rule)] bg-[var(--bg-row-hover)] p-3">
                <div className="text-[var(--text-muted)]">Monitoring z std</div>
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

      {/* Pipeline Run Audit History */}
      {runs.length > 0 && (
        <div className="rounded-[var(--radius-panel)] border border-[var(--border-rule)] bg-[var(--bg-surface)] p-5">
          <div className="mb-3 border-b border-[var(--border-rule)] pb-3">
            <h2 className="heading-balance text-base font-semibold text-[var(--text-ink)]">
              Automated Scoring Run Ledger
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              Reproducible pipeline executions persisted to DuckDB with config hashes
            </p>
          </div>
          <div className="scroll-contain overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-rule)] text-[var(--text-muted)]">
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
                  <tr key={r.run_id} className="border-b border-[var(--bg-inset)] text-[var(--text-ink)]">
                    <td className="font-mono-tabular py-2.5 pr-4 font-medium">{r.run_id}</td>
                    <td className="font-mono-tabular py-2.5 pr-4 text-[var(--text-muted)]">
                      {r.config_hash}
                    </td>
                    <td className="font-mono-tabular py-2.5 pr-4 text-right">
                      {r.monitoring_rows.toLocaleString()}
                    </td>
                    <td className="font-mono-tabular py-2.5 pr-4 text-right">
                      {r.monitoring_z_mean.toFixed(4)}
                    </td>
                    <td className="font-mono-tabular py-2.5 pr-4 text-right">
                      {r.incidents_flagged}
                    </td>
                    <td className="font-mono-tabular py-2.5 text-right font-semibold">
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
