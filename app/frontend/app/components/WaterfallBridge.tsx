"use client";

import React from "react";
import { fmtUsd, type IncidentWaterfall } from "./types";

interface BridgeStep {
  label: string;
  start: number;
  end: number;
  delta: number;
  kind: "anchor" | "pos" | "neg" | "final";
}

export function WaterfallBridge({ waterfall }: { waterfall: IncidentWaterfall }) {
  const expected = waterfall.expected_revenue_usd;
  const vol = waterfall.volume_shift_usd;
  const v2c = waterfall.view_to_cart_shift_usd;
  const c2p = waterfall.cart_to_purchase_shift_usd;
  const aov = waterfall.aov_shift_usd;
  const actual = waterfall.actual_revenue_usd;

  const r1 = expected + vol;
  const r2 = r1 + v2c;
  const r3 = r2 + c2p;
  const r4 = r3 + aov;

  const steps: BridgeStep[] = [
    { label: "Expected", start: 0, end: expected, delta: expected, kind: "anchor" },
    { label: "Volume", start: expected, end: r1, delta: vol, kind: vol >= 0 ? "pos" : "neg" },
    { label: "View to Cart", start: r1, end: r2, delta: v2c, kind: v2c >= 0 ? "pos" : "neg" },
    { label: "Cart to Buy", start: r2, end: r3, delta: c2p, kind: c2p >= 0 ? "pos" : "neg" },
    { label: "AOV Mix", start: r3, end: r4, delta: aov, kind: aov >= 0 ? "pos" : "neg" },
    { label: "Actual", start: 0, end: actual, delta: waterfall.total_delta_usd, kind: "final" },
  ];

  const allVals = steps.flatMap((s) => [s.start, s.end, 0]);
  const minV = Math.min(0, ...allVals);
  const maxV = Math.max(100, ...allVals) * 1.12;

  const width = 460;
  const height = 196;
  const padL = 12;
  const padR = 12;
  const padT = 24;
  const padB = 30;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const yOf = (v: number) => padT + innerH - ((v - minV) / Math.max(maxV - minV, 1)) * innerH;
  const colW = innerW / steps.length;
  const barW = colW * 0.56;

  return (
    <div className="space-y-2.5">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full">
        {/* Baseline zero line */}
        <line x1={padL} y1={yOf(0)} x2={width - padR} y2={yOf(0)} stroke="#C6CFDC" strokeWidth="1" />

        {steps.map((step, i) => {
          const x = padL + i * colW + (colW - barW) / 2;
          const topY = yOf(Math.max(step.start, step.end));
          const botY = yOf(Math.min(step.start, step.end));
          const barH = Math.max(3, botY - topY);

          const fill =
            step.kind === "anchor"
              ? "#1E40AF"
              : step.kind === "final"
                ? "#11161E"
                : step.kind === "pos"
                  ? "#047857"
                  : "#BE123C";

          const next = steps[i + 1];
          const labelValue =
            step.kind === "anchor"
              ? fmtUsd(step.end)
              : step.kind === "final"
                ? `${fmtUsd(actual)}`
                : `${step.delta > 0 ? "+" : ""}${fmtUsd(step.delta)}`;

          return (
            <g key={step.label}>
              {/* Connector to next running balance */}
              {next && step.kind !== "final" && (
                <line
                  x1={x + barW}
                  y1={yOf(step.end)}
                  x2={padL + (i + 1) * colW + (colW - barW) / 2}
                  y2={yOf(step.end)}
                  stroke="#94A3B8"
                  strokeDasharray="2 2"
                />
              )}

              <rect x={x} y={topY} width={barW} height={barH} fill={fill} rx={2} />

              <text
                x={x + barW / 2}
                y={Math.max(12, topY - 5)}
                textAnchor="middle"
                fontSize="9.5"
                fontWeight="600"
                fill={step.kind === "neg" ? "#BE123C" : step.kind === "pos" ? "#047857" : "#11161E"}
                className="font-mono-tabular"
              >
                {labelValue}
              </text>

              <text
                x={x + barW / 2}
                y={height - 10}
                textAnchor="middle"
                fontSize="9.5"
                fill="#525E70"
              >
                {step.label}
              </text>
            </g>
          );
        })}
      </svg>

      {/* Tabular Summary Strip */}
      <div className="flex items-center justify-between border-t border-[#DDE2EA] pt-2 text-xs">
        <span className="text-[#525E70]">Net conversion exposure</span>
        <span
          className={`font-mono-tabular font-semibold ${
            waterfall.total_delta_usd < 0 ? "text-[#BE123C]" : "text-[#047857]"
          }`}
        >
          {waterfall.total_delta_usd > 0 ? "+" : ""}
          {fmtUsd(waterfall.total_delta_usd)}
        </span>
      </div>
    </div>
  );
}
