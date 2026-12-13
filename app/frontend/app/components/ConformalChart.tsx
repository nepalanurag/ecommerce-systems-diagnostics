"use client";

import React, { useMemo, useState } from "react";
import { fmtUsd, type TimePoint } from "./types";

type ChartMode = "conformal" | "residual" | "revenue";
type Resolution = "smoothed" | "hourly";

interface PlottedPoint extends TimePoint {
  has_breach: boolean;
  has_dup_spike: boolean;
}

function buildSmoothPath(coords: Array<[number, number]>): string {
  if (coords.length === 0) return "";
  if (coords.length === 1) return `M ${coords[0][0].toFixed(1)} ${coords[0][1].toFixed(1)}`;
  let d = `M ${coords[0][0].toFixed(1)} ${coords[0][1].toFixed(1)}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[Math.max(0, i - 1)];
    const p1 = coords[i];
    const p2 = coords[i + 1];
    const p3 = coords[Math.min(coords.length - 1, i + 2)];
    const c1x = p1[0] + (p2[0] - p0[0]) / 6;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
  }
  return d;
}

export function ConformalChart({
  points,
  onsetTimestamp,
}: {
  points: TimePoint[];
  onsetTimestamp?: string;
}) {
  const [mode, setMode] = useState<ChartMode>("conformal");
  const [resolution, setResolution] = useState<Resolution>("smoothed");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const series: PlottedPoint[] = useMemo(() => {
    if (!points.length) return [];
    if (resolution === "hourly") {
      return points.map((p) => ({
        ...p,
        has_breach: p.window_role === "monitoring" && p.conv_actual < p.conv_lower,
        has_dup_spike: p.window_role === "monitoring" && p.duplicate_event_rate > 0.03,
      }));
    }

    // Aggregate into calm 4-hour buckets weighted by session count so the trend is easy to scan
    const out: PlottedPoint[] = [];
    for (let i = 0; i < points.length; i += 4) {
      const chunk = points.slice(i, i + 4);
      const totalSess = chunk.reduce((s, x) => s + Math.max(1, x.sessions), 0);
      const wAvg = (fn: (x: TimePoint) => number) =>
        chunk.reduce((s, x) => s + fn(x) * Math.max(1, x.sessions), 0) / totalSess;

      const hasBreach = chunk.some(
        (x) => x.window_role === "monitoring" && x.conv_actual < x.conv_lower
      );
      const hasDup = chunk.some(
        (x) => x.window_role === "monitoring" && x.duplicate_event_rate > 0.03
      );
      const monPoint = chunk.find((x) => x.window_role === "monitoring");
      out.push({
        timestamp: chunk[0].timestamp,
        window_role: monPoint ? "monitoring" : chunk[0].window_role,
        sessions: chunk.reduce((s, x) => s + x.sessions, 0),
        conv_actual: wAvg((x) => x.conv_actual),
        conv_pred: wAvg((x) => x.conv_pred),
        conv_lower: wAvg((x) => x.conv_lower),
        conv_upper: wAvg((x) => x.conv_upper),
        conv_z: chunk.reduce((s, x) => s + x.conv_z, 0) / chunk.length,
        cart_to_purchase_rate: wAvg((x) => x.cart_to_purchase_rate),
        duplicate_event_rate: Math.max(...chunk.map((x) => x.duplicate_event_rate)),
        missing_category_rate: wAvg((x) => x.missing_category_rate),
        total_revenue: chunk.reduce((s, x) => s + x.total_revenue, 0),
        has_breach: hasBreach,
        has_dup_spike: hasDup,
      });
    }
    return out;
  }, [points, resolution]);

  const width = 820;
  const height = 272;
  const padL = 52;
  const padR = 16;
  const padT = 20;
  const padB = 32;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const monStartIdx = useMemo(
    () => series.findIndex((p) => p.window_role === "monitoring"),
    [series]
  );
  const onsetIdx = useMemo(
    () => (onsetTimestamp ? series.findIndex((p) => p.timestamp >= onsetTimestamp) : -1),
    [series, onsetTimestamp]
  );

  const defaultIdx = useMemo(() => {
    if (!series.length) return 0;
    if (onsetIdx >= 0) return onsetIdx;
    return series.length - 1;
  }, [series.length, onsetIdx]);

  const activeIdx =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < series.length ? hoverIdx : defaultIdx;
  const activePoint = series[activeIdx] || null;

  if (!series.length) {
    return (
      <div className="flex h-64 items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-sm text-[var(--text-muted)]">
        No hourly observations available for this segment.
      </div>
    );
  }

  const xOf = (i: number) => padL + (i / Math.max(series.length - 1, 1)) * innerW;

  const handlePointer = (clientX: number, rect: DOMRect) => {
    const relX = ((clientX - rect.left) / rect.width) * width;
    const clamped = Math.max(padL, Math.min(width - padR, relX));
    const ratio = (clamped - padL) / Math.max(innerW, 1);
    const idx = Math.round(ratio * Math.max(series.length - 1, 0));
    setHoverIdx(Math.max(0, Math.min(series.length - 1, idx)));
  };

  let minY = 0;
  let maxY = 0.08;
  if (mode === "conformal") {
    const vals = series.flatMap((p) => [p.conv_actual, p.conv_pred, p.conv_lower, p.conv_upper]);
    maxY = Math.max(0.04, ...vals) * 1.12;
    minY = 0;
  } else if (mode === "residual") {
    const zs = series.map((p) => p.conv_z);
    const absMax = Math.max(3.2, ...zs.map((z) => Math.abs(z)));
    maxY = Math.ceil(absMax * 10) / 10;
    minY = -maxY;
  } else {
    const revs = series.map((p) => p.total_revenue);
    maxY = Math.max(1000, ...revs) * 1.14;
    minY = 0;
  }

  const yOf = (v: number) =>
    padT + innerH - ((v - minY) / Math.max(maxY - minY, 1e-6)) * innerH;

  const yTicks =
    mode === "residual"
      ? [minY, minY / 2, 0, maxY / 2, maxY]
      : [0, 0.33, 0.66, 1].map((f) => minY + f * (maxY - minY));

  const formatTick = (v: number) => {
    if (mode === "conformal") return `${(v * 100).toFixed(1)}%`;
    if (mode === "residual") return `${v >= 0 ? "+" : ""}${v.toFixed(1)}z`;
    return fmtUsd(v);
  };

  const upperCoords: Array<[number, number]> = series.map((p, i) => [xOf(i), yOf(p.conv_upper)]);
  const lowerCoords: Array<[number, number]> = series.map((p, i) => [xOf(i), yOf(p.conv_lower)]);
  const predCoords: Array<[number, number]> = series.map((p, i) => [xOf(i), yOf(p.conv_pred)]);
  const primaryCoords: Array<[number, number]> = series.map((p, i) => [
    xOf(i),
    yOf(mode === "conformal" ? p.conv_actual : mode === "residual" ? p.conv_z : p.total_revenue),
  ]);

  const bandPoly =
    mode === "conformal"
      ? [
          ...upperCoords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`),
          ...[...lowerCoords].reverse().map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`),
        ].join(" ")
      : "";

  const predPath = mode === "conformal" ? buildSmoothPath(predCoords) : "";
  const primaryPath = buildSmoothPath(primaryCoords);
  const areaFillPath =
    mode !== "residual" && primaryCoords.length > 1
      ? `${primaryPath} L ${primaryCoords[primaryCoords.length - 1][0].toFixed(1)} ${yOf(minY).toFixed(1)} L ${primaryCoords[0][0].toFixed(1)} ${yOf(minY).toFixed(1)} Z`
      : "";

  const activeY = primaryCoords[activeIdx]?.[1] ?? yOf(0);

  return (
    <div className="space-y-4">
      {/* Compact Controls & Inline Readout */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Chart metric view"
            className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-1 text-xs"
          >
            {[
              { id: "conformal", label: "Conversion" },
              { id: "residual", label: "Residual z" },
              { id: "revenue", label: "Revenue" },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={mode === tab.id}
                onClick={() => setMode(tab.id as ChartMode)}
                className={`rounded-md px-3 py-1 font-medium transition-colors ${
                  mode === tab.id
                    ? "bg-[var(--bg-surface)] text-[var(--text-ink)] shadow-xs"
                    : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-1 text-xs">
            {[
              { id: "smoothed", label: "4h smoothed" },
              { id: "hourly", label: "1h raw" },
            ].map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  setResolution(r.id as Resolution);
                  setHoverIdx(null);
                }}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  resolution === r.id
                    ? "bg-[var(--bg-surface)] text-[var(--text-ink)] shadow-xs"
                    : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>

        {/* Clean Single-Line Hover Inspector Strip */}
        {activePoint && (
          <div
            aria-live="polite"
            className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-[var(--bg-subtle)] px-3 py-1.5 text-xs"
          >
            <span className="font-mono-tabular font-semibold text-[var(--text-ink)]">
              {activePoint.timestamp.slice(5, 16)}
            </span>
            <span className="font-mono-tabular text-[var(--text-muted)]">
              Actual{" "}
              <strong className="text-[var(--text-ink)]">
                {(activePoint.conv_actual * 100).toFixed(2)}%
              </strong>
            </span>
            <span className="font-mono-tabular text-[var(--accent-primary)]">
              Expected {(activePoint.conv_pred * 100).toFixed(2)}%
            </span>
            <span
              className={`font-mono-tabular font-medium ${
                activePoint.conv_z < -2
                  ? "text-[var(--status-breach)]"
                  : "text-[var(--text-muted)]"
              }`}
            >
              {activePoint.conv_z >= 0 ? "+" : ""}
              {activePoint.conv_z.toFixed(2)}z
            </span>
            <span className="font-mono-tabular text-[var(--text-ink)]">
              {fmtUsd(activePoint.total_revenue)}
            </span>
          </div>
        )}
      </div>

      {/* Interactive SVG Plot */}
      <div className="scroll-contain w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          tabIndex={0}
          role="img"
          aria-label="Funnel conversion timeline chart. Use left and right arrow keys to inspect periods."
          className="w-full min-w-[560px] cursor-crosshair select-none"
          onMouseMove={(e) => handlePointer(e.clientX, e.currentTarget.getBoundingClientRect())}
          onMouseLeave={() => setHoverIdx(null)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") {
              e.preventDefault();
              setHoverIdx(Math.max(0, activeIdx - 1));
            } else if (e.key === "ArrowRight") {
              e.preventDefault();
              setHoverIdx(Math.min(series.length - 1, activeIdx + 1));
            }
          }}
        >
          <defs>
            <linearGradient id="esd-area-grad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent-primary)" stopOpacity="0.12" />
              <stop offset="100%" stopColor="var(--accent-primary)" stopOpacity="0.0" />
            </linearGradient>
          </defs>

          {/* Subtle Monitoring Region Wash */}
          {monStartIdx > 0 && (
            <rect
              x={xOf(monStartIdx)}
              y={padT}
              width={width - padR - xOf(monStartIdx)}
              height={innerH}
              fill="var(--bg-subtle)"
              fillOpacity="0.55"
              rx={4}
            />
          )}

          {/* Minimal Horizontal Gridlines */}
          {yTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={padL}
                y1={yOf(tick)}
                x2={width - padR}
                y2={yOf(tick)}
                stroke="var(--border-hairline)"
                strokeWidth="1"
              />
              <text
                x={padL - 10}
                y={yOf(tick) + 3.5}
                textAnchor="end"
                fill="var(--text-subtle)"
                fontSize="10.5"
                className="font-mono-tabular"
              >
                {formatTick(tick)}
              </text>
            </g>
          ))}

          {/* Reference z = +/-2 bounds */}
          {mode === "residual" && (
            <>
              <line
                x1={padL}
                y1={yOf(2)}
                x2={width - padR}
                y2={yOf(2)}
                stroke="var(--accent-primary)"
                strokeOpacity="0.35"
                strokeDasharray="4 4"
              />
              <line
                x1={padL}
                y1={yOf(-2)}
                x2={width - padR}
                y2={yOf(-2)}
                stroke="var(--status-breach)"
                strokeOpacity="0.45"
                strokeDasharray="4 4"
              />
            </>
          )}

          {/* Split-Conformal 90% Interval Polygon */}
          {mode === "conformal" && <polygon points={bandPoly} fill="rgba(37, 99, 235, 0.08)" />}

          {/* Soft Area Fill under Primary Line */}
          {areaFillPath && <path d={areaFillPath} fill="url(#esd-area-grad)" />}

          {/* Monitoring Window Label */}
          {monStartIdx > 0 && (
            <g>
              <line
                x1={xOf(monStartIdx)}
                y1={padT}
                x2={xOf(monStartIdx)}
                y2={height - padB}
                stroke="var(--text-subtle)"
                strokeOpacity="0.45"
                strokeDasharray="3 3"
              />
              <text
                x={xOf(monStartIdx) + 6}
                y={padT + 12}
                fill="var(--text-muted)"
                fontSize="10.5"
                fontWeight="500"
              >
                Monitoring
              </text>
            </g>
          )}

          {/* CUSUM Onset Callout */}
          {onsetIdx >= 0 && (
            <g>
              <line
                x1={xOf(onsetIdx)}
                y1={padT}
                x2={xOf(onsetIdx)}
                y2={height - padB}
                stroke="var(--status-breach)"
                strokeWidth="1.4"
                strokeDasharray="3 2"
              />
              <text
                x={xOf(onsetIdx) + 6}
                y={padT + 26}
                fill="var(--status-breach)"
                fontSize="10.5"
                fontWeight="600"
              >
                Incident onset
              </text>
            </g>
          )}

          {/* Predicted Dashed Baseline */}
          {mode === "conformal" && (
            <path
              d={predPath}
              fill="none"
              stroke="var(--accent-primary)"
              strokeOpacity="0.65"
              strokeWidth="1.6"
              strokeDasharray="5 4"
            />
          )}

          {/* Observed Primary Curve */}
          <path d={primaryPath} fill="none" stroke="var(--text-ink)" strokeWidth="2.1" />

          {/* Distinct Anomaly Markers (Circle = Breach, Diamond = Duplicate Telemetry Spike) */}
          {series.map((p, i) => {
            if (!p.has_breach && !p.has_dup_spike) return null;
            const [cx, cy] = primaryCoords[i];
            if (p.has_dup_spike) {
              return (
                <polygon
                  key={i}
                  points={`${cx},${cy - 4} ${cx + 4},${cy} ${cx},${cy + 4} ${cx - 4},${cy}`}
                  fill="var(--status-telemetry)"
                  stroke="var(--bg-surface)"
                  strokeWidth="1.2"
                />
              );
            }
            return (
              <circle
                key={i}
                cx={cx}
                cy={cy}
                r={3.5}
                fill="var(--status-breach)"
                stroke="var(--bg-surface)"
                strokeWidth="1.2"
              />
            );
          })}

          {/* Crosshair Scrubber */}
          {activePoint && (
            <g>
              <line
                x1={xOf(activeIdx)}
                y1={padT}
                x2={xOf(activeIdx)}
                y2={height - padB}
                stroke="var(--accent-primary)"
                strokeOpacity="0.45"
                strokeWidth="1"
              />
              <circle
                cx={xOf(activeIdx)}
                cy={activeY}
                r={4.5}
                fill="var(--bg-surface)"
                stroke="var(--accent-primary)"
                strokeWidth="2.2"
              />
            </g>
          )}

          {/* X Axis Ticks */}
          {[0, Math.floor(series.length * 0.33), Math.floor(series.length * 0.66), series.length - 1]
            .filter((idx, i, arr) => idx >= 0 && arr.indexOf(idx) === i)
            .map((idx) => (
              <text
                key={idx}
                x={xOf(idx)}
                y={height - 8}
                textAnchor={idx === 0 ? "start" : idx === series.length - 1 ? "end" : "middle"}
                fill="var(--text-subtle)"
                fontSize="10.5"
                className="font-mono-tabular"
              >
                {series[idx]?.timestamp.slice(5, 16)}
              </text>
            ))}
        </svg>
      </div>

      {/* Quiet Legend Footer */}
      <div className="flex flex-wrap items-center gap-5 text-xs text-[var(--text-muted)]">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded-full bg-[var(--text-ink)]" aria-hidden="true" />
          Observed
        </span>
        {mode === "conformal" && (
          <>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-0.5 w-4 border-t border-dashed border-[var(--accent-primary)]"
                aria-hidden="true"
              />
              Model expectation
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className="h-2.5 w-3.5 rounded-[2px] bg-[var(--accent-soft)] ring-1 ring-[var(--accent-primary)]/25"
                aria-hidden="true"
              />
              90% interval
            </span>
          </>
        )}
        <span className="inline-flex items-center gap-1.5">
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <circle cx="5" cy="5" r="3.5" fill="var(--status-breach)" />
          </svg>
          Conversion drop
        </span>
        <span className="inline-flex items-center gap-1.5">
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <polygon points="5,1 9,5 5,9 1,5" fill="var(--status-telemetry)" />
          </svg>
          Duplicate replay
        </span>
      </div>
    </div>
  );
}
