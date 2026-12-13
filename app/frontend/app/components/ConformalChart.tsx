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
      <div className="flex h-72 items-center justify-center border border-[#DDE2EA] bg-[#EEF1F5] text-sm text-[#525E70]">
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

  // Axis bounds per metric mode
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

  // Paths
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
      {/* Mode Switcher + Legend */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex border border-[#DDE2EA] bg-[#EEF1F5] p-0.5 text-xs">
          {[
            { id: "conformal", label: "Conversion vs. 90% Conformal" },
            { id: "residual", label: "Residual Z-Score" },
            { id: "revenue", label: "Hourly Revenue" },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setMode(tab.id as ChartMode)}
              className={`px-2.5 py-1 font-medium transition-colors ${
                mode === tab.id
                  ? "bg-white text-[#11161E] shadow-xs"
                  : "text-[#525E70] hover:text-[#11161E]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#525E70]">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-0.5 w-3.5 bg-[#11161E]" />
            Observed
          </span>
          {mode === "conformal" && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3.5 border-t border-dashed border-[#1E40AF]" />
                Predicted
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-3 bg-[#1E40AF]/15 border border-[#1E40AF]/40" />
                90% Conformal
              </span>
            </>
          )}
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#BE123C]" />
            Conversion breach
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-[#B45309]" />
            Duplicate spike
          </span>
        </div>
      </div>

      {/* Synchronized Inspector Readout */}
      {activePoint && (
        <div className="grid grid-cols-2 gap-px border border-[#DDE2EA] bg-[#DDE2EA] text-xs sm:grid-cols-6">
          <div className="bg-[#EEF1F5]/70 px-2.5 py-1.5">
            <div className="text-[11px] text-[#525E70]">Hour inspected</div>
            <div className="font-mono-tabular font-semibold text-[#11161E]">
              {activePoint.timestamp.slice(5, 16)}
            </div>
          </div>
          <div className="bg-[#EEF1F5]/70 px-2.5 py-1.5">
            <div className="text-[11px] text-[#525E70]">Observed / Expected</div>
            <div className="font-mono-tabular font-semibold text-[#11161E]">
              {(activePoint.conv_actual * 100).toFixed(2)}% /{" "}
              {(activePoint.conv_pred * 100).toFixed(2)}%
            </div>
          </div>
          <div className="bg-[#EEF1F5]/70 px-2.5 py-1.5">
            <div className="text-[11px] text-[#525E70]">90% Band</div>
            <div className="font-mono-tabular text-[#1E40AF]">
              [{(activePoint.conv_lower * 100).toFixed(1)}%,{" "}
              {(activePoint.conv_upper * 100).toFixed(1)}%]
            </div>
          </div>
          <div className="bg-[#EEF1F5]/70 px-2.5 py-1.5">
            <div className="text-[11px] text-[#525E70]">Residual z</div>
            <div
              className={`font-mono-tabular font-semibold ${
                activePoint.conv_z < -2 ? "text-[#BE123C]" : "text-[#11161E]"
              }`}
            >
              {activePoint.conv_z >= 0 ? "+" : ""}
              {activePoint.conv_z.toFixed(2)}
            </div>
          </div>
          <div className="bg-[#EEF1F5]/70 px-2.5 py-1.5">
            <div className="text-[11px] text-[#525E70]">Duplicate rate</div>
            <div
              className={`font-mono-tabular font-semibold ${
                activePoint.duplicate_event_rate > 0.03 ? "text-[#B45309]" : "text-[#11161E]"
              }`}
            >
              {(activePoint.duplicate_event_rate * 100).toFixed(2)}%
            </div>
          </div>
          <div className="bg-[#EEF1F5]/70 px-2.5 py-1.5">
            <div className="text-[11px] text-[#525E70]">Revenue / Sessions</div>
            <div className="font-mono-tabular font-semibold text-[#11161E]">
              {fmtUsd(activePoint.total_revenue)} ({activePoint.sessions})
            </div>
          </div>
        </div>
      )}

      {/* Interactive SVG Plot */}
      <div className="w-full overflow-x-auto border border-[#DDE2EA] bg-white p-2">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          tabIndex={0}
          aria-label="Hourly diagnostic timeseries chart. Use left and right arrow keys to inspect hours."
          className="w-full min-w-[600px] cursor-crosshair select-none focus:outline-none"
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
          {/* Shaded Calibration vs Monitoring Region */}
          {monStartIdx > 0 && (
            <rect
              x={xOf(monStartIdx)}
              y={padT}
              width={width - padR - xOf(monStartIdx)}
              height={innerH}
              fill="#F8FAFC"
            />
          )}

          {/* Grid & Y Ticks */}
          {yTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={padL}
                y1={yOf(tick)}
                x2={width - padR}
                y2={yOf(tick)}
                stroke={mode === "residual" && Math.abs(tick) < 1e-6 ? "#94A3B8" : "#ECEFF4"}
                strokeWidth={mode === "residual" && Math.abs(tick) < 1e-6 ? 1.2 : 1}
              />
              <text
                x={padL - 8}
                y={yOf(tick) + 3.5}
                textAnchor="end"
                fill="#525E70"
                fontSize="10"
                className="font-mono-tabular"
              >
                {formatTick(tick)}
              </text>
            </g>
          ))}

          {/* Reference z = +/- 2 bounds in Residual mode */}
          {mode === "residual" && (
            <>
              <line
                x1={padL}
                y1={yOf(2)}
                x2={width - padR}
                y2={yOf(2)}
                stroke="#1E40AF"
                strokeOpacity="0.35"
                strokeDasharray="4 4"
              />
              <line
                x1={padL}
                y1={yOf(-2)}
                x2={width - padR}
                y2={yOf(-2)}
                stroke="#BE123C"
                strokeOpacity="0.45"
                strokeDasharray="4 4"
              />
            </>
          )}

          {/* Split-conformal 90% confidence polygon */}
          {mode === "conformal" && (
            <polygon points={bandPoly} fill="rgba(30, 64, 175, 0.10)" />
          )}

          {/* Monitoring boundary */}
          {monStartIdx > 0 && (
            <g>
              <line
                x1={xOf(monStartIdx)}
                y1={padT}
                x2={xOf(monStartIdx)}
                y2={height - padB}
                stroke="#788496"
                strokeDasharray="3 3"
              />
              <text
                x={xOf(monStartIdx) + 5}
                y={padT - 7}
                fill="#525E70"
                fontSize="10"
                fontWeight="500"
              >
                Monitoring window
              </text>
            </g>
          )}

          {/* CUSUM Onset vertical line */}
          {onsetIdx >= 0 && (
            <g>
              <line
                x1={xOf(onsetIdx)}
                y1={padT}
                x2={xOf(onsetIdx)}
                y2={height - padB}
                stroke="#BE123C"
                strokeWidth="1.4"
                strokeDasharray="3 2"
              />
              <text
                x={xOf(onsetIdx) + 5}
                y={padT + 12}
                fill="#BE123C"
                fontSize="10"
                fontWeight="600"
              >
                CUSUM onset
              </text>
            </g>
          )}

          {/* Predicted curve */}
          {mode === "conformal" && (
            <path
              d={predPath}
              fill="none"
              stroke="#1E40AF"
              strokeWidth="1.5"
              strokeDasharray="4 3"
            />
          )}

          {/* Observed curve */}
          <path d={primaryPath} fill="none" stroke="#11161E" strokeWidth="1.75" />

          {/* Anomaly dots */}
          {points.map((p, i) => {
            const isDup = p.duplicate_event_rate > 0.03;
            const isConvBreach = p.conv_actual < p.conv_lower;
            if (p.window_role !== "monitoring" || (!isDup && !isConvBreach)) return null;
            const yVal =
              mode === "conformal"
                ? p.conv_actual
                : mode === "residual"
                  ? p.conv_z
                  : p.total_revenue;
            return (
              <circle
                key={i}
                cx={xOf(i)}
                cy={yOf(yVal)}
                r={2.8}
                fill={isDup ? "#B45309" : "#BE123C"}
              />
            );
          })}

          {/* Crosshair cursor */}
          {activePoint && (
            <g>
              <line
                x1={xOf(activeIdx)}
                y1={padT}
                x2={xOf(activeIdx)}
                y2={height - padB}
                stroke="#1E40AF"
                strokeWidth="1"
              />
              <circle
                cx={xOf(activeIdx)}
                cy={yOf(activeYVal)}
                r={4.2}
                fill="#FFFFFF"
                stroke="#1E40AF"
                strokeWidth="2"
              />
            </g>
          )}

          {/* X Axis labels */}
          {[0, Math.floor(points.length * 0.33), Math.floor(points.length * 0.66), points.length - 1]
            .filter((idx, i, arr) => idx >= 0 && arr.indexOf(idx) === i)
            .map((idx) => (
              <text
                key={idx}
                x={xOf(idx)}
                y={height - 10}
                textAnchor={idx === 0 ? "start" : idx === points.length - 1 ? "end" : "middle"}
                fill="#525E70"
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
