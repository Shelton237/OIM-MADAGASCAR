import { useEffect, useRef, useState } from "react";
import type { FigureBar, FigureSeries } from "./api";

const DEFAULT_W = 640;
const H = 170;
const PAD = { l: 34, r: 18, t: 8, b: 22 };

/** Round axis maximum (1, 2, 2.5, 5 times a power of ten) so that the grid lines carry readable values. */
function niceMax(v: number): number {
  if (v <= 0) return 1;
  const mag = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (v <= m * mag) return m * mag;
  return 10 * mag;
}

/** "2026-03-02" becomes "02/03" (day/month, as in the mock-up axes). */
function shortDate(x: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})/.exec(x);
  return m ? `${m[2]}/${m[1]}` : x;
}

/** Series over time (first one dark, second light), drawn inline so that it prints and scales without a chart library. */
export function LineChart({
  series,
  label,
}: {
  series: FigureSeries[];
  label: string;
}) {
  // The drawing is as wide as its container (no stretching of text); the right margin keeps the last date label whole.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(DEFAULT_W);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () =>
      setW(Math.max(280, Math.round(el.clientWidth)) || DEFAULT_W);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const first = series[0];
  const n = Math.max(0, ...series.map((s) => s.points.length));
  if (!first || n < 2) return null;
  const values = series.flatMap((s) => s.points.map((p) => p.y));
  const max = niceMax(Math.max(...values, 0));
  const x = (i: number) => PAD.l + (i / (n - 1)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - v / max) * (H - PAD.t - PAD.b);
  const path = (s: FigureSeries) =>
    s.points
      .map(
        (p, i) =>
          `${i === 0 ? "M" : "L"}${x(i).toFixed(1)} ${y(p.y).toFixed(1)}`,
      )
      .join(" ");
  const ticks = [0, 1, 2, 3, 4].map((k) => (max * k) / 4);
  const labelEvery = Math.max(1, Math.round(n / 7));
  const classes = ["rep-chart-entries", "rep-chart-exits", "rep-chart-other"];
  return (
    <div ref={box} className="rep-chart-box">
      <svg
        className="rep-chart"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={label}
        style={{ aspectRatio: `${W} / ${H}` }}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line
              x1={PAD.l}
              x2={W - PAD.r}
              y1={y(v)}
              y2={y(v)}
              className="rep-chart-grid"
            />
            <text
              x={PAD.l - 6}
              y={y(v) + 3}
              textAnchor="end"
              className="rep-chart-ax"
            >
              {Math.round(v)}
            </text>
          </g>
        ))}
        {first.points.map((p, i) =>
          i % labelEvery === 0 ? (
            <text
              key={p.x}
              x={x(i)}
              y={H - 6}
              textAnchor="middle"
              className="rep-chart-ax"
            >
              {shortDate(p.x)}
            </text>
          ) : null,
        )}
        {[...series].reverse().map((s) => (
          <path
            key={s.key}
            d={path(s)}
            className={classes[Math.min(series.indexOf(s), classes.length - 1)]}
            fill="none"
          />
        ))}
      </svg>
    </div>
  );
}

/** Horizontal bars with the value text computed by the server (`display`). */
export function BarList({ bars, label }: { bars: FigureBar[]; label: string }) {
  const max = Math.max(...bars.map((b) => b.value), 0) || 1;
  return (
    <ul className="rep-bars" aria-label={label}>
      {bars.map((b) => (
        <li key={b.key}>
          <span className="rep-bar-label">{b.label}</span>
          <span className="rep-bar-track" aria-hidden="true">
            <span
              className="rep-bar-fill"
              style={{ width: `${Math.max(2, (b.value / max) * 100)}%` }}
            />
          </span>
          <span className="rep-bar-value">{b.display}</span>
        </li>
      ))}
    </ul>
  );
}
