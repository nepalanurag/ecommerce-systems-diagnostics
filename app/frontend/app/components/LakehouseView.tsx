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
    <div className="space-y-6">
      {/* Architecture & Scale Strip */}
      <div className="grid grid-cols-1 gap-px border border-[#DDE2EA] bg-[#DDE2EA] sm:grid-cols-2 lg:grid-cols-4">
        <div className="bg-white p-4">
          <div className="text-xs font-medium text-[#525E70]">GitHub Archive JSON Lake</div>
          <div className="font-mono-tabular mt-1.5 text-2xl font-semibold tracking-tight text-[#11161E]">
            {(gh?.total_valid_events || 0).toLocaleString()}
          </div>
          <div className="mt-1 text-xs text-[#525E70]">
            {(gh?.distinct_actors || 0).toLocaleString()} actors across{" "}
            {(gh?.distinct_repos || 0).toLocaleString()} repositories
          </div>
        </div>

        <div className="bg-white p-4">
          <div className="text-xs font-medium text-[#525E70]">Order JSONL Dead-Letter Queue</div>
          <div className="font-mono-tabular mt-1.5 text-2xl font-semibold tracking-tight text-[#B45309]">
            {(dlq?.dlq_records || 0).toLocaleString()} quarantined
          </div>
          <div className="mt-1 text-xs text-[#525E70]">
            {((dlq?.dlq_rate || 0) * 100).toFixed(2)}% rate from{" "}
            {(dlq?.total_records || 0).toLocaleString()} events
          </div>
        </div>

        <div className="bg-white p-4">
          <div className="text-xs font-medium text-[#525E70]">NoSQL Session Store</div>
          <div className="font-mono-tabular mt-1.5 text-2xl font-semibold tracking-tight text-[#1E40AF]">
            {(dlq?.nosql_total_documents || 0).toLocaleString()}
          </div>
          <div className="mt-1 text-xs text-[#525E70]">
            DynamoDB-compatible JSON session documents
          </div>
        </div>

        <div className="bg-white p-4">
          <div className="text-xs font-medium text-[#525E70]">Curated Partition Freshness</div>
          <div
            className={`font-mono-tabular mt-1.5 text-2xl font-semibold tracking-tight ${
              obs?.freshness_ok ? "text-[#047857]" : "text-[#B45309]"
            }`}
          >
            {obs?.freshness_ok ? "SLA Healthy" : "Attention Needed"}
          </div>
          <div className="mt-1 text-xs text-[#525E70]">
            {obs?.total_partition_days ?? "--"} daily partitions through{" "}
            {obs?.latest_partition_date ?? "--"}
          </div>
        </div>
      </div>

      {/* PySpark Optimizations + DLQ Breakdown */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="border border-[#DDE2EA] bg-white p-5 lg:col-span-7">
          <div className="mb-4 flex items-baseline justify-between border-b border-[#DDE2EA] pb-3">
            <div>
              <h2 className="text-base font-semibold text-[#11161E]">
                Measured PySpark Cluster Benchmarks
              </h2>
              <p className="mt-0.5 text-xs text-[#525E70]">
                REES46 clickstream and nested GitHub Archive JSON workloads on 3-node Spark
              </p>
            </div>
            <span className="font-mono-tabular text-xs text-[#525E70]">
              {gh?.spark_master || "spark://spark-master:7077"}
            </span>
          </div>

          <div className="space-y-3">
            {[...(overview?.spark_benchmarks || []), ...(gh?.benchmarks || [])].map((b, idx) => {
              const barPct = Math.max(4, Math.min(100, b.speedup_pct));
              return (
                <div key={idx} className="border border-[#DDE2EA] bg-[#F8FAFC] p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-xs font-semibold text-[#11161E]">{b.name}</span>
                    <span className="font-mono-tabular bg-[#047857]/10 px-2 py-0.5 text-xs font-semibold text-[#047857]">
                      {b.speedup_pct.toFixed(1)}% faster
                    </span>
                  </div>
                  <div className="mt-2.5 h-1.5 w-full bg-[#DDE2EA]">
                    <div className="h-full bg-[#047857]" style={{ width: `${barPct}%` }} />
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs text-[#525E70]">
                    <span className="font-mono-tabular">
                      Baseline: {b.baseline_seconds}s
                    </span>
                    <span className="font-mono-tabular font-semibold text-[#11161E]">
                      Optimized: {b.optimized_seconds}s
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="border border-[#DDE2EA] bg-white p-5 lg:col-span-5">
          <div className="mb-4 border-b border-[#DDE2EA] pb-3">
            <h2 className="text-base font-semibold text-[#11161E]">
              Schema Gate &amp; DLQ Error Taxonomy
            </h2>
            <p className="mt-0.5 text-xs text-[#525E70]">
              Malformed payloads isolated prior to downstream star-schema merges
            </p>
          </div>

          <div className="space-y-3.5">
            {errorEntries.length === 0 ? (
              <p className="text-xs text-[#525E70]">No quarantined payloads recorded.</p>
            ) : (
              errorEntries.map(([reason, count]) => {
                const share = (count / totalDlq) * 100;
                return (
                  <div key={reason} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono-tabular font-medium text-[#11161E]">{reason}</span>
                      <span className="font-mono-tabular text-[#525E70]">
                        {count} ({share.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="h-2 w-full bg-[#EEF1F5]">
                      <div className="h-full bg-[#B45309]" style={{ width: `${share}%` }} />
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="mt-5 border-t border-[#DDE2EA] pt-4 text-xs text-[#525E70]">
            <div className="flex items-center justify-between">
              <span>Automated bot traffic share (GH Archive)</span>
              <span className="font-mono-tabular font-semibold text-[#11161E]">
                {((gh?.bot_traffic_share || 0) * 100).toFixed(2)}%
              </span>
            </div>
            <div className="mt-1.5 flex items-center justify-between">
              <span>Latest order gateway latency</span>
              <span className="font-mono-tabular font-semibold text-[#11161E]">
                {obs?.latest_order_latency_ms ?? "--"} ms
              </span>
            </div>
            <div className="mt-1.5 flex items-center justify-between">
              <span>Latest payment failure rate</span>
              <span className="font-mono-tabular font-semibold text-[#11161E]">
                {((obs?.latest_order_fail_rate || 0) * 100).toFixed(2)}%
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Query Performance Tuning Table (PostgreSQL 16 + DuckDB) */}
      <div className="border border-[#DDE2EA] bg-white p-5">
        <div className="mb-4 border-b border-[#DDE2EA] pb-3">
          <h2 className="text-base font-semibold text-[#11161E]">
            SQL Query Plan &amp; Index Optimization Benchmarks
          </h2>
          <p className="mt-0.5 text-xs text-[#525E70]">
            Measured EXPLAIN ANALYZE latencies and shared buffer read reductions across PostgreSQL 16 and DuckDB
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#DDE2EA] text-[#525E70]">
                <th className="py-2.5 pr-4 font-medium">Query</th>
                <th className="py-2.5 pr-4 font-medium">Engine</th>
                <th className="py-2.5 pr-4 font-medium">Tuning Technique &amp; Buffers</th>
                <th className="py-2.5 pr-4 text-right font-medium">Before</th>
                <th className="py-2.5 pr-4 text-right font-medium">After</th>
                <th className="py-2.5 text-right font-medium">Reduction</th>
              </tr>
            </thead>
            <tbody>
              {(lakehouse.postgres_tuning?.queries || []).map((q) => (
                <tr key={`pg-${q.id}`} className="border-b border-[#EEF1F5] text-[#11161E]">
                  <td className="font-mono-tabular py-2.5 pr-4 font-semibold text-[#1E40AF]">
                    {q.id}
                  </td>
                  <td className="py-2.5 pr-4 text-[#525E70]">PostgreSQL 16</td>
                  <td className="py-2.5 pr-4">
                    <div className="font-medium text-[#11161E]">{q.title}</div>
                    <div className="font-mono-tabular text-[11px] text-[#525E70]">
                      Shared buffers: {q.before_buffers.toLocaleString()} reduced to{" "}
                      {q.after_buffers.toLocaleString()}
                    </div>
                  </td>
                  <td className="font-mono-tabular py-2.5 pr-4 text-right text-[#525E70]">
                    {q.before_ms} ms
                  </td>
                  <td className="font-mono-tabular py-2.5 pr-4 text-right font-semibold text-[#047857]">
                    {q.after_ms} ms
                  </td>
                  <td className="font-mono-tabular py-2.5 text-right font-semibold text-[#047857]">
                    -{q.speedup_pct}%
                  </td>
                </tr>
              ))}
              {(lakehouse.query_tuning?.queries || []).map((q) => (
                <tr key={`duck-${q.id}`} className="border-b border-[#EEF1F5] text-[#11161E]">
                  <td className="font-mono-tabular py-2.5 pr-4 font-semibold">{q.id}</td>
                  <td className="py-2.5 pr-4 text-[#525E70]">
                    {lakehouse.query_tuning?.engine || "DuckDB"}
                  </td>
                  <td className="py-2.5 pr-4">
                    <div className="font-medium text-[#11161E]">{q.title}</div>
                    <div className="text-[11px] text-[#525E70]">{q.optimization}</div>
                  </td>
                  <td className="font-mono-tabular py-2.5 pr-4 text-right text-[#525E70]">
                    {q.before_ms} ms
                  </td>
                  <td className="font-mono-tabular py-2.5 pr-4 text-right font-semibold text-[#047857]">
                    {q.after_ms} ms
                  </td>
                  <td className="font-mono-tabular py-2.5 text-right font-semibold text-[#047857]">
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
