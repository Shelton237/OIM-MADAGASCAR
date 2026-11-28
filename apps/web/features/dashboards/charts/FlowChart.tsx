"use client";

import { useFormatter, useLocale } from "next-intl";
import { localized } from "../lib/localized";
import type { Series } from "../types";

const W = 560;
const PAD = { l: 34, r: 8, t: 10, b: 22 };
const TICK_EVERY = 14;

/** "2026-03-16" gives "16/03", read from the string so that no time zone can shift the day. */
function dayLabel(x: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(x);
  return m ? `${m[2]}/${m[1]}` : x;
}

/**
 * Daily flows as two lines (first series in the primary colour, second in the secondary one), with five horizontal
 * guides and a label every 14 days. The data is also offered as a table by the caller (R-NF-20).
 */
export function FlowChart({ series, label, height = 200, tickEvery = TICK_EVERY }: { series: Series[]; label: string; height?: number; tickEvery?: number }) {
  const format = useFormatter();
  const locale = useLocale();
  const [first, second] = series;
  const n = Math.max(0, ...series.map((s) => s.points.length));
  const values = series.flatMap((s) => s.points.map((p) => p.y ?? 0));
  const max = (values.length ? Math.max(...values) : 0) * 1.08 || 1;
  const iw = W - PAD.l - PAD.r;
  const ih = height - PAD.t - PAD.b;
  const px = (i: number) => PAD.l + (n > 1 ? (i / (n - 1)) * iw : iw / 2);
  const py = (v: number) => PAD.t + ih - (v / max) * ih;
  // A series hidden as a whole (every point null, small-cell rule) draws no line: a flat line at zero would read as "none".
  const path = (s: Series | undefined) =>
    s && s.points.some((p) => p.y !== null) ? s.points.map((p, i) => `${i ? "L" : "M"}${px(i).toFixed(1)} ${py(p.y ?? 0).toFixed(1)}`).join("") : "";
  const axis = first?.points ?? [];
  const names = series.map((s) => localized(s.label, locale, s.key)).join(", ");

  return (
    <svg className="fmp-lc" viewBox={`0 0 ${W} ${height}`} role="img" aria-label={`${label} (${names})`}>
      {[0, 1, 2, 3, 4].map((g) => {
        const y = PAD.t + (ih * g) / 4;
        return (
          <g key={g}>
            <line className="fmp-lc-grid" x1={PAD.l} x2={W - PAD.r} y1={y.toFixed(1)} y2={y.toFixed(1)} />
            <text className="fmp-lc-ax" x={PAD.l - 5} y={(y + 3.5).toFixed(1)} textAnchor="end">
              {format.number(Math.round(max * (1 - g / 4)))}
            </text>
          </g>
        );
      })}
      {axis.map((p, i) =>
        i % tickEvery === 0 ? (
          <text key={p.x} className="fmp-lc-ax" x={px(i).toFixed(1)} y={height - 6} textAnchor="middle">
            {dayLabel(p.x)}
          </text>
        ) : null,
      )}
      <path className="fmp-lc-l2" d={path(second)} />
      <path className="fmp-lc-l1" d={path(first)} />
    </svg>
  );
}
