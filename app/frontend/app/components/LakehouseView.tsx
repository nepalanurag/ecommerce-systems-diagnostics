"use client";

import React from "react";
import type { LakehouseData, OverviewData } from "./types";

export function LakehouseView({
  lakehouse,
  overview,
}: {
  lakehouse: LakehouseData;
  overview: OverviewData | null;
}) {
  const gh = lakehouse.gharchive_spark || overview?.gharchive_spark;
  const dlq = lakehouse.ingestion_dlq;
  const obs = lakehouse.observability;
  const errorEntries = Object.entries(dlq?.error_breakdown || {});
  const totalDlq = Math.max(1, dlq?.dlq_records || 1);

  return (
    <div className="space-y-8">
      {/* Unboxed Summary Strip */}
      <div className="grid grid-cols-2 gap-6 lg:grid-cols-4">
        <div>
          <div className="text-xs font-medium text-[var(--text-muted)]">GH Archive JSON events</div>
          <div className="font-mono-tabular mt-1 text-2xl font-bold tracking-tight text-[var(--text-ink)]">
            {(gh?.total_valid_events || 0).toLocaleString()}
          </div>
          <div className="mt-1 text-xs text-[var(--text-subtle)]">
            {(gh?.distinct_repos || 0).toLocaleString()} repositories scanned
          </div>
        </div>

        <div>
          <div className="text-xs font-medium text-[var(--text-muted)]">Quarantined payloads</div>
          <div className="font-mono-tabular mt-1 text-2xl font-bold tracking-tight text-[var(--status-telemetry)]">
            {(dlq?.dlq_records || 0).toLocaleString()}
          </div>
          <div className="mt-1 text-xs text-[var(--text-subtle)]">
            {((dlq?.dlq_rate || 0) * 100).toFixed(2)}% isolated to dead-letter queue
          </div>
        </div>

        <div>
          <div className="text-xs font-medium text-[var(--text-muted)]">NoSQL session docs</div>
          <div className="font-mono-tabular mt-1 text-2xl font-bold tracking-tight text-[var(--accent-primary)]">
            {(dlq?.nosql_total_documents || 0).toLocaleString()}
          </div>
          <div className="mt-1 text-xs text-[var(--text-subtle)]">
            DynamoDB schema store
          </div>
        </div>

        <div>
          <div className="text-xs font-medium text-[var(--text-muted)]">Partition freshness</div>
          <div
            className={`font-mono-tabular mt-1 text-2xl font-bold tracking-tight ${
              obs?.freshness_ok ? "text-[var(--status-healthy)]" : "text-[var(--status-telemetry)]"
            }`}
          >
            {obs?.freshness_ok ? "SLA Healthy" : "Attention Needed"}
          </div>
          <div className="mt-1 text-xs text-[var(--text-subtle)]">
            {obs?.total_partition_days ?? "--"} days through {obs?.latest_partition_date ?? "--"}
          </div>
        </div>
      </div>

      {/* Spark Benchmarks & DLQ Taxonomy */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="studio-card min-w-0 p-6 lg:col-span-7">
          <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[var(--text-ink)]">
                Spark cluster optimizations
              </h2>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                Partition pruning, broadcast hash joins, and 8-way key salting
              </p>
            </div>
            <span className="font-mono-tabular text-xs text-[var(--text-subtle)]">
              {gh?.spark_master || "spark://spark-master:7077"}
            </span>
          </div>

          <div className="space-y-4">
            {[...(overview?.spark_benchmarks || []), ...(gh?.benchmarks || [])].map((b, idx) => {
              const barPct = Math.max(4, Math.min(100, b.speedup_pct));
              return (
                <div key={idx} className="rounded-xl bg-[var(--bg-subtle)]/70 p-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--text-ink)]">{b.name}</span>
                    <span className="font-mono-tabular rounded-full bg-[var(--status-healthy-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--status-healthy)]">
                      {b.speedup_pct.toFixed(1)}% faster
                    </span>
                  </div>
                  <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-[var(--border-hairline)]">
                    <div
                      className="h-full rounded-full bg-[var(--status-healthy)]"
                      style={{ width: `${barPct}%` }}
                    />
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs text-[var(--text-muted)]">
                    <span className="font-mono-tabular">Baseline {b.baseline_seconds}s</span>
                    <span className="font-mono-tabular font-semibold text-[var(--text-ink)]">
                      Optimized {b.optimized_seconds}s
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="studio-card min-w-0 p-6 lg:col-span-5">
          <div className="mb-5">
            <h2 className="text-base font-semibold text-[var(--text-ink)]">
              Dead-letter queue taxonomy
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              Corrupt JSON events isolated prior to warehouse load
            </p>
          </div>

          <div className="space-y-4">
            {errorEntries.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">No quarantined payloads recorded.</p>
            ) : (
              errorEntries.map(([reason, count]) => {
                const share = (count / totalDlq) * 100;
                return (
                  <div key={reason} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono-tabular font-medium text-[var(--text-ink)]">
                        {reason}
                      </span>
                      <span className="font-mono-tabular text-[var(--text-muted)]">
                        {count} ({share.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                      <div
                        className="h-full rounded-full bg-[var(--status-telemetry)]"
                        style={{ width: `${share}%` }}
                      />
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="mt-6 space-y-2 border-t border-[var(--border-hairline)] pt-4 text-xs text-[var(--text-muted)]">
            <div className="flex items-center justify-between">
              <span>Bot traffic share (GH Archive)</span>
              <span className="font-mono-tabular font-semibold text-[var(--text-ink)]">
                {((gh?.bot_traffic_share || 0) * 100).toFixed(2)}%
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Order gateway latency</span>
              <span className="font-mono-tabular font-semibold text-[var(--text-ink)]">
                {obs?.latest_order_latency_ms ?? "--"} ms
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span>Payment failure rate</span>
              <span className="font-mono-tabular font-semibold text-[var(--text-ink)]">
                {((obs?.latest_order_fail_rate || 0) * 100).toFixed(2)}%
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* SQL Tuning Table */}
      <div className="studio-card p-6">
        <div className="mb-4">
          <h2 className="text-base font-semibold text-[var(--text-ink)]">
            Query performance &amp; index tuning
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            Measured EXPLAIN ANALYZE latency and shared buffer reductions on PostgreSQL 16 and DuckDB
          </p>
        </div>

        <div className="scroll-contain overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-hairline)] text-[var(--text-subtle)]">
                <th className="py-3 pr-4 font-medium">Query</th>
                <th className="py-3 pr-4 font-medium">Engine</th>
                <th className="py-3 pr-4 font-medium">Optimization</th>
                <th className="py-3 pr-4 text-right font-medium">Before</th>
                <th className="py-3 pr-4 text-right font-medium">After</th>
                <th className="py-3 text-right font-medium">Speedup</th>
              </tr>
            </thead>
            <tbody>
              {(lakehouse.postgres_tuning?.queries || []).map((q) => (
                <tr key={`pg-${q.id}`} className="border-b border-[var(--border-hairline)]">
                  <td className="font-mono-tabular py-3.5 pr-4 font-semibold text-[var(--accent-primary)]">
                    {q.id}
                  </td>
                  <td className="py-3.5 pr-4 text-[var(--text-muted)]">PostgreSQL 16</td>
                  <td className="py-3.5 pr-4">
                    <div className="font-medium text-[var(--text-ink)]">{q.title}</div>
                    <div className="font-mono-tabular text-[11px] text-[var(--text-subtle)]">
                      {q.before_buffers.toLocaleString()} down to {q.after_buffers.toLocaleString()} buffers
                    </div>
                  </td>
                  <td className="font-mono-tabular py-3.5 pr-4 text-right text-[var(--text-muted)]">
                    {q.before_ms} ms
                  </td>
                  <td className="font-mono-tabular py-3.5 pr-4 text-right font-semibold text-[var(--status-healthy)]">
                    {q.after_ms} ms
                  </td>
                  <td className="font-mono-tabular py-3.5 text-right font-semibold text-[var(--status-healthy)]">
                    -{q.speedup_pct}%
                  </td>
                </tr>
              ))}
              {(lakehouse.query_tuning?.queries || []).map((q) => (
                <tr key={`duck-${q.id}`} className="border-b border-[var(--border-hairline)]">
                  <td className="font-mono-tabular py-3.5 pr-4 font-semibold text-[var(--text-ink)]">
                    {q.id}
                  </td>
                  <td className="py-3.5 pr-4 text-[var(--text-muted)]">
                    {lakehouse.query_tuning?.engine || "DuckDB"}
                  </td>
                  <td className="py-3.5 pr-4">
                    <div className="font-medium text-[var(--text-ink)]">{q.title}</div>
                    <div className="text-[11px] text-[var(--text-subtle)]">{q.optimization}</div>
                  </td>
                  <td className="font-mono-tabular py-3.5 pr-4 text-right text-[var(--text-muted)]">
                    {q.before_ms} ms
                  </td>
                  <td className="font-mono-tabular py-3.5 pr-4 text-right font-semibold text-[var(--status-healthy)]">
                    {q.after_ms} ms
                  </td>
                  <td className="font-mono-tabular py-3.5 text-right font-semibold text-[var(--status-healthy)]">
                    -{q.speedup_pct}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
