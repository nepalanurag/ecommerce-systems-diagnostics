"use client";

import React, { useMemo, useState } from "react";
import { fmtUsd, type TimePoint } from "./types";

type ChartMode = "conformal" | "residual" | "revenue";

export function ConformalChart({
  points,
  onsetTimestamp,
}: {
  points: TimePoint[];
  onsetTimestamp?: string;
}) {
  const [mode, setMode] = useState<ChartMode>("conformal");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 840;
  const height = 280;
  const padL = 56;
  const padR = 16;
  const padT = 24;
  const padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const monStartIdx = useMemo(
    () => points.findIndex((p) => p.window_role === "monitoring"),
    [points]
  );
  const onsetIdx = useMemo(
    () => (onsetTimestamp ? points.findIndex((p) => p.timestamp >= onsetTimestamp) : -1),
    [points, onsetTimestamp]
  );

  const defaultIdx = useMemo(() => {
    if (!points.length) return 0;
    if (onsetIdx >= 0) return onsetIdx;
    return points.length - 1;
  }, [points.length, onsetIdx]);

  const activeIdx =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < points.length ? hoverIdx : defaultIdx;
  const activePoint = points[activeIdx] || null;

  if (!points.length) {
    return (
      <div className="flex h-72 items-center justify-center border border-[var(--border-rule)] bg-[var(--bg-inset)] text-sm text-[var(--text-muted)]">
        No hourly observations loaded for the selected slice.
      </div>
    );
  }

  const xOf = (i: number) => padL + (i / Math.max(points.length - 1, 1)) * innerW;

  const handlePointer = (clientX: number, rect: DOMRect) => {
    const relX = ((clientX - rect.left) / rect.width) * width;
    const clamped = Math.max(padL, Math.min(width - padR, relX));
    const ratio = (clamped - padL) / Math.max(innerW, 1);
    const idx = Math.round(ratio * Math.max(points.length - 1, 0));
    setHoverIdx(Math.max(0, Math.min(points.length - 1, idx)));
  };

  let minY = 0;
  let maxY = 0.08;
  if (mode === "conformal") {
    const vals = points.flatMap((p) => [p.conv_actual, p.conv_pred, p.conv_lower, p.conv_upper]);
    maxY = Math.max(0.04, ...vals) * 1.1;
    minY = 0;
  } else if (mode === "residual") {
    const zs = points.map((p) => p.conv_z);
    const absMax = Math.max(3.5, ...zs.map((z) => Math.abs(z)));
    maxY = Math.ceil(absMax * 10) / 10;
    minY = -maxY;
  } else {
    const revs = points.map((p) => p.total_revenue);
    maxY = Math.max(1000, ...revs) * 1.12;
    minY = 0;
  }

  const yOf = (v: number) =>
    padT + innerH - ((v - minY) / Math.max(maxY - minY, 1e-6)) * innerH;

  const yTicks =
    mode === "residual"
      ? [minY, minY / 2, 0, maxY / 2, maxY]
      : [0, 0.25, 0.5, 0.75, 1].map((f) => minY + f * (maxY - minY));

  const formatTick = (v: number) => {
    if (mode === "conformal") return `${(v * 100).toFixed(1)}%`;
    if (mode === "residual") return `${v >= 0 ? "+" : ""}${v.toFixed(1)}z`;
    return fmtUsd(v);
  };

  const bandPoly =
    mode === "conformal"
      ? [
          ...points.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.conv_upper).toFixed(1)}`),
          ...[...points]
            .reverse()
            .map(
              (p, idx) =>
                `${xOf(points.length - 1 - idx).toFixed(1)},${yOf(p.conv_lower).toFixed(1)}`
            ),
        ].join(" ")
      : "";

  const predPath =
    mode === "conformal"
      ? points
          .map((p, i) => `${i === 0 ? "M" : "L"} ${xOf(i).toFixed(1)} ${yOf(p.conv_pred).toFixed(1)}`)
          .join(" ")
      : "";

  const primaryPath = points
    .map((p, i) => {
      const yVal =
        mode === "conformal"
          ? p.conv_actual
          : mode === "residual"
            ? p.conv_z
            : p.total_revenue;
      return `${i === 0 ? "M" : "L"} ${xOf(i).toFixed(1)} ${yOf(yVal).toFixed(1)}`;
    })
    .join(" ");

  const activeYVal = activePoint
    ? mode === "conformal"
      ? activePoint.conv_actual
      : mode === "residual"
        ? activePoint.conv_z
        : activePoint.total_revenue
    : 0;

  return (
    <div className="space-y-3">
      {/* Mode Switcher & Shape-Encoded Accessible Legend */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div
          role="tablist"
          aria-label="Chart metric view"
          className="inline-flex border border-[var(--border-rule)] bg-[var(--bg-inset)] p-0.5 text-xs"
        >
          {[
            { id: "conformal", label: "Conversion vs. 90% Conformal" },
            { id: "residual", label: "Residual Z-Score" },
            { id: "revenue", label: "Hourly Revenue" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={mode === tab.id}
              onClick={() => setMode(tab.id as ChartMode)}
              className={`min-h-[30px] rounded-[2px] px-2.5 py-1 font-medium transition-colors ${
                mode === tab.id
                  ? "bg-[var(--bg-surface)] text-[var(--text-ink)] shadow-xs"
                  : "text-[var(--text-muted)] hover:text-[var(--text-ink)]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3.5 text-xs text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3.5 bg-[var(--text-ink)]" aria-hidden="true" />
            Observed
          </span>
          {mode === "conformal" && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-0.5 w-3.5 border-t border-dashed border-[var(--accent-primary)]"
                  aria-hidden="true"
                />
                Predicted
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2.5 w-3 border border-[var(--accent-primary)]/40 bg-[var(--accent-soft)]"
                  aria-hidden="true"
                />
                90% Conformal
              </span>
            </>
          )}
          <span className="inline-flex items-center gap-1.5">
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <circle cx="5" cy="5" r="3.5" fill="var(--status-breach)" />
            </svg>
            Conversion breach
          </span>
          <span className="inline-flex items-center gap-1.5">
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <polygon points="5,1 9,5 5,9 1,5" fill="var(--status-telemetry)" />
            </svg>
            Duplicate spike
          </span>
        </div>
      </div>

      {/* Synchronized Inspector Readout */}
      {activePoint && (
        <div
          aria-live="polite"
          className="grid grid-cols-2 gap-px border border-[var(--border-rule)] bg-[var(--border-rule)] text-xs sm:grid-cols-6"
        >
          <div className="min-w-0 bg-[var(--bg-inset)] px-2.5 py-2">
            <div className="text-[11px] text-[var(--text-muted)]">Hour inspected</div>
            <div className="font-mono-tabular font-semibold text-[var(--text-ink)]">
              {activePoint.timestamp.slice(5, 16)}
            </div>
          </div>
          <div className="min-w-0 bg-[var(--bg-inset)] px-2.5 py-2">
            <div className="text-[11px] text-[var(--text-muted)]">Observed / Expected</div>
            <div className="font-mono-tabular font-semibold text-[var(--text-ink)]">
              {(activePoint.conv_actual * 100).toFixed(2)}% /{" "}
              {(activePoint.conv_pred * 100).toFixed(2)}%
            </div>
          </div>
          <div className="min-w-0 bg-[var(--bg-inset)] px-2.5 py-2">
            <div className="text-[11px] text-[var(--text-muted)]">90% Band</div>
            <div className="font-mono-tabular text-[var(--accent-primary)]">
              [{(activePoint.conv_lower * 100).toFixed(1)}%,{" "}
              {(activePoint.conv_upper * 100).toFixed(1)}%]
            </div>
          </div>
          <div className="min-w-0 bg-[var(--bg-inset)] px-2.5 py-2">
            <div className="text-[11px] text-[var(--text-muted)]">Residual z</div>
            <div
              className={`font-mono-tabular font-semibold ${
                activePoint.conv_z < -2
                  ? "text-[var(--status-breach)]"
                  : "text-[var(--text-ink)]"
              }`}
            >
              {activePoint.conv_z >= 0 ? "+" : ""}
              {activePoint.conv_z.toFixed(2)}
            </div>
          </div>
          <div className="min-w-0 bg-[var(--bg-inset)] px-2.5 py-2">
            <div className="text-[11px] text-[var(--text-muted)]">Duplicate rate</div>
            <div
              className={`font-mono-tabular font-semibold ${
                activePoint.duplicate_event_rate > 0.03
                  ? "text-[var(--status-telemetry)]"
                  : "text-[var(--text-ink)]"
              }`}
            >
              {(activePoint.duplicate_event_rate * 100).toFixed(2)}%
            </div>
          </div>
          <div className="min-w-0 bg-[var(--bg-inset)] px-2.5 py-2">
            <div className="text-[11px] text-[var(--text-muted)]">Revenue (Sessions)</div>
            <div className="font-mono-tabular font-semibold text-[var(--text-ink)]">
              {fmtUsd(activePoint.total_revenue)} ({activePoint.sessions})
            </div>
          </div>
        </div>
      )}

      {/* Interactive SVG Plot */}
      <div className="scroll-contain w-full overflow-x-auto border border-[var(--border-rule)] bg-[var(--bg-surface)] p-2">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          tabIndex={0}
          role="img"
          aria-label="Hourly diagnostic timeseries chart. Press left or right arrow keys to step across hours."
          className="w-full min-w-[600px] cursor-crosshair select-none"
          onMouseMove={(e) => handlePointer(e.clientX, e.currentTarget.getBoundingClientRect())}
          onMouseLeave={() => setHoverIdx(null)}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") {
              e.preventDefault();
              setHoverIdx(Math.max(0, activeIdx - 1));
            } else if (e.key === "ArrowRight") {
              e.preventDefault();
              setHoverIdx(Math.min(points.length - 1, activeIdx + 1));
            }
          }}
        >
          {/* Calibration vs Monitoring Window Region */}
          {monStartIdx > 0 && (
            <rect
              x={xOf(monStartIdx)}
              y={padT}
              width={width - padR - xOf(monStartIdx)}
              height={innerH}
              fill="var(--bg-row-hover)"
            />
          )}

          {/* Solid 1px Architectural Horizontal Gridlines */}
          {yTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={padL}
                y1={yOf(tick)}
                x2={width - padR}
                y2={yOf(tick)}
                stroke={
                  mode === "residual" && Math.abs(tick) < 1e-6
                    ? "var(--border-strong)"
                    : "var(--border-rule)"
                }
                strokeWidth={mode === "residual" && Math.abs(tick) < 1e-6 ? 1.2 : 1}
                strokeOpacity={mode === "residual" && Math.abs(tick) < 1e-6 ? 1 : 0.65}
              />
              <text
                x={padL - 8}
                y={yOf(tick) + 3.5}
                textAnchor="end"
                fill="var(--text-muted)"
                fontSize="10"
                className="font-mono-tabular"
              >
                {formatTick(tick)}
              </text>
            </g>
          ))}

          {/* +/- 2-Sigma Reference Bounds in Residual Z mode */}
          {mode === "residual" && (
            <>
              <line
                x1={padL}
                y1={yOf(2)}
                x2={width - padR}
                y2={yOf(2)}
                stroke="var(--accent-primary)"
                strokeOpacity="0.4"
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
          {mode === "conformal" && (
            <polygon points={bandPoly} fill="rgba(30, 64, 175, 0.09)" />
          )}

          {/* Monitoring Start Divider */}
          {monStartIdx > 0 && (
            <g>
              <line
                x1={xOf(monStartIdx)}
                y1={padT}
                x2={xOf(monStartIdx)}
                y2={height - padB}
                stroke="var(--text-subtle)"
                strokeDasharray="3 3"
              />
              <text
                x={xOf(monStartIdx) + 5}
                y={padT - 7}
                fill="var(--text-muted)"
                fontSize="10"
                fontWeight="500"
              >
                Monitoring window
              </text>
            </g>
          )}

          {/* CUSUM Onset Marker */}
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
                x={xOf(onsetIdx) + 5}
                y={padT + 12}
                fill="var(--status-breach)"
                fontSize="10"
                fontWeight="600"
              >
                CUSUM onset
              </text>
            </g>
          )}

          {/* Predicted Baseline Curve */}
          {mode === "conformal" && (
            <path
              d={predPath}
              fill="none"
              stroke="var(--accent-primary)"
              strokeWidth="1.5"
              strokeDasharray="4 3"
            />
          )}

          {/* Observed Curve */}
          <path d={primaryPath} fill="none" stroke="var(--text-ink)" strokeWidth="1.8" />

          {/* Shape-Differentiated Anomaly Markers (Circle = Breach, Diamond = Duplicate Spike) */}
          {points.map((p, i) => {
            const isDup = p.duplicate_event_rate > 0.03;
            const isConvBreach = p.conv_actual < p.conv_lower;
            if (p.window_role !== "monitoring" || (!isDup && !isConvBreach)) return null;
            const cx = xOf(i);
            const cy = yOf(
              mode === "conformal"
                ? p.conv_actual
                : mode === "residual"
                  ? p.conv_z
                  : p.total_revenue
            );
            if (isDup) {
              return (
                <polygon
                  key={i}
                  points={`${cx},${cy - 3.6} ${cx + 3.6},${cy} ${cx},${cy + 3.6} ${cx - 3.6},${cy}`}
                  fill="var(--status-telemetry)"
                  stroke="var(--bg-surface)"
                  strokeWidth="0.75"
                />
              );
            }
            return (
              <circle
                key={i}
                cx={cx}
                cy={cy}
                r={3}
                fill="var(--status-breach)"
                stroke="var(--bg-surface)"
                strokeWidth="0.75"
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
                strokeWidth="1"
              />
              <circle
                cx={xOf(activeIdx)}
                cy={yOf(activeYVal)}
                r={4.2}
                fill="var(--bg-surface)"
                stroke="var(--accent-primary)"
                strokeWidth="2"
              />
            </g>
          )}

          {/* X Axis Tick Labels */}
          {[0, Math.floor(points.length * 0.33), Math.floor(points.length * 0.66), points.length - 1]
            .filter((idx, i, arr) => idx >= 0 && arr.indexOf(idx) === i)
            .map((idx) => (
              <text
                key={idx}
                x={xOf(idx)}
                y={height - 10}
                textAnchor={idx === 0 ? "start" : idx === points.length - 1 ? "end" : "middle"}
                fill="var(--text-muted)"
                fontSize="10"
                className="font-mono-tabular"
              >
                {points[idx]?.timestamp.slice(5, 16)}
              </text>
            ))}
        </svg>
      </div>
    </div>
  );
}
