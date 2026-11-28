"use client";

import type { ReactNode } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { largestRemainder } from "../lib/format";
import { localized } from "../lib/localized";
import type { Series } from "../types";

/** Signed delta with an arrow and a tone, never colour alone (00 section 5.8). Unset direction stays neutral. */
export function Delta({ pct, favourable }: { pct: number; favourable?: "up" | "down" }) {
  const format = useFormatter();
  const t = useTranslations("dsb.widget");
  const up = pct > 0;
  const flat = pct === 0;
  const good = favourable ? (favourable === "up" ? up : !up) : null;
  const tone = flat || good === null ? "neutral" : good ? "good" : "bad";
  const text = format.number(Math.abs(pct) / 100, { style: "percent", maximumFractionDigits: 1 });
  return (
    <span className="dsb-delta" data-tone={tone} aria-label={t(up ? "deltaUp" : flat ? "deltaFlat" : "deltaDown", { value: text })}>
      <span aria-hidden="true">{flat ? "▬" : up ? "▲" : "▼"}</span> {flat ? "" : up ? "+" : "−"}
      {text}
    </span>
  );
}

export function KpiCard({
  label,
  value,
  sub,
  delta,
  menu,
  icon,
}: {
  /** Decorative pictogram of the figure, with the tone of its tile. */
  icon?: { path: string; tone: "brand" | "success" | "danger" };
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  delta?: ReactNode;
  /** Actions of the figure (drill-down, export), drawn in the corner of the card. */
  menu?: ReactNode;
}) {
  return (
    // Named group: assistive technologies (and the end-to-end tests) read "label: value" as one figure.
    <div className="dsb-kpi" role="group" aria-label={label} data-icon={icon ? "true" : undefined}>
      {menu ? <div className="dsb-kpi-menu">{menu}</div> : null}
      {icon ? (
        <span className="dsb-kpi-ico" data-tone={icon.tone} aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" focusable="false">
            <path d={icon.path} />
          </svg>
        </span>
      ) : null}
      <div className="dsb-kpi-label">{label}</div>
      <div className="dsb-kpi-value num">{value}</div>
      {delta ? <div className="dsb-kpi-sub">{delta}</div> : null}
      {sub ? <div className="dsb-kpi-sub tiny">{sub}</div> : null}
    </div>
  );
}

export interface BarRowItem {
  key: string;
  label: string;
  /** Displayed value text, e.g. "58 %" or "153". */
  valueText: string;
  /** 0 to 100: track fill. In "share" mode it is the share itself, in "count" mode relative to the maximum. */
  fill: number;
  /** Accessible sentence, e.g. "Réseaux sociaux : 120 répondants (38 %)". */
  aria?: string;
  title?: string;
}

/** Horizontal bar rows (00 section 5.9). The value is always text; the bar is only a visual aid. */
export function BarRows({ items, variant = "brand" }: { items: BarRowItem[]; variant?: "brand" | "warn" | "ok" }) {
  return (
    <ul className="dsb-bars">
      {items.map((item) => (
        <li key={item.key} className="dsb-bar" title={item.title ?? item.aria} aria-label={item.aria}>
          <span className="dsb-bar-label">{item.label}</span>
          <span className="dsb-bar-track" aria-hidden="true">
            <span className="dsb-bar-fill" data-variant={variant} style={{ width: `${Math.max(0, Math.min(100, item.fill))}%` }} />
          </span>
          <span className="dsb-bar-value num">{item.valueText}</span>
        </li>
      ))}
    </ul>
  );
}

/** Two-segment split with the percentage written inside each segment (00 section 5.10). */
export function SplitBar({ female, male, label }: { female: number; male: number; label: string }) {
  const [f, m] = largestRemainder([female, male]) as [number, number];
  return (
    <div className="dsb-split" role="img" aria-label={label}>
      <span className="dsb-split-seg" data-seg="a" style={{ width: `${f}%` }}>
        {f > 8 ? `${f} %` : ""}
      </span>
      <span className="dsb-split-seg" data-seg="b" style={{ width: `${m}%` }}>
        {m > 8 ? `${m} %` : ""}
      </span>
    </div>
  );
}

/** Small donut drawn in SVG (84 px, 12 px stroke); the value is written in the centre, not only in a legend. */
export function MiniDonut({
  percent,
  label,
  centre,
}: {
  percent: number;
  label: string;
  centre?: string;
}) {
  const r = 36;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <svg className="dsb-donut" width="84" height="84" viewBox="0 0 84 84" role="img" aria-label={label}>
      <circle cx="42" cy="42" r={r} fill="none" stroke="var(--line)" strokeWidth="12" />
      <circle
        cx="42"
        cy="42"
        r={r}
        fill="none"
        stroke="var(--brand)"
        strokeWidth="12"
        strokeDasharray={`${(clamped / 100) * c} ${c}`}
        transform="rotate(-90 42 42)"
      />
      <text x="42" y="47" textAnchor="middle" className="dsb-donut-text">
        {centre ?? `${clamped} %`}
      </text>
    </svg>
  );
}

/** Accessible alternative to every chart: the series as a table (R-NF-20, 02 section 6). */
export function SeriesTable({ series, caption, suppressedLabel }: { series: Series[]; caption: string; suppressedLabel: string }) {
  const format = useFormatter();
  const locale = useLocale();
  const keys: string[] = [];
  const labels = new Map<string, string>();
  for (const s of series)
    for (const p of s.points)
      if (!labels.has(p.x)) {
        keys.push(p.x);
        labels.set(
          p.x,
          p.label
            ? localized(p.label, locale, p.x)
            : /^\d{4}-\d{2}-\d{2}/.test(p.x)
              ? format.dateTime(new Date(p.x), { dateStyle: "medium" })
              : p.x,
        );
      }
  return (
    <div className="ui-tablewrap dsb-scroll" tabIndex={0} role="region" aria-label={caption}>
      <table className="ui-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col" />
            {series.map((s) => (
              <th key={s.key} scope="col" className="num">
                {localized(s.label, locale, s.key)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {keys.map((k) => (
            <tr key={k}>
              <th scope="row">{labels.get(k)}</th>
              {series.map((s) => {
                const p = s.points.find((pt) => pt.x === k);
                return (
                  <td key={s.key} className="num">
                    {!p || p.y === null ? (p?.suppressed ? suppressedLabel : "-") : format.number(p.y)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Trend line without axes (national panel). The values are also given in text by the caller; this is a visual aid. */
export function Sparkline({ values, label }: { values: number[]; label: string }) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const w = 100;
  const h = 30;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(2)},${(h - 2 - ((v - min) / span) * (h - 4)).toFixed(2)}`);
  return (
    <svg className="dsb-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <polygon points={`0,${h} ${pts.join(" ")} ${w},${h}`} className="dsb-spark-area" />
      <polyline points={pts.join(" ")} className="dsb-spark-line" fill="none" vectorEffect="non-scaling-stroke" />
      <line x1={w} x2={w} y1="0" y2={h} className="dsb-spark-end" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export interface RingSlice {
  key: string;
  label: string;
  /** Whole percentage, the slices summing to 100. */
  share: number;
}

/** Ring with its legend (percentages written in text, never colour alone). */
export function Ring({ slices, label }: { slices: RingSlice[]; label: string }) {
  const r = 34;
  const c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="dsb-ring">
      <svg width="92" height="92" viewBox="0 0 92 92" role="img" aria-label={label}>
        <circle cx="46" cy="46" r={r} fill="none" stroke="var(--line-2)" strokeWidth="12" />
        {slices.map((s, i) => {
          const len = (s.share / 100) * c;
          const el = (
            <circle
              key={s.key}
              cx="46"
              cy="46"
              r={r}
              fill="none"
              className="dsb-ring-seg"
              data-i={i}
              strokeWidth="12"
              strokeDasharray={`${len} ${c - len}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 46 46)"
            />
          );
          offset += len;
          return el;
        })}
      </svg>
      <ul className="dsb-ring-legend">
        {slices.map((s, i) => (
          <li key={s.key}>
            <span className="dsb-ring-swatch" data-i={i} aria-hidden="true" />
            <span>{s.label}</span>
            <strong className="num">{s.share} %</strong>
          </li>
        ))}
      </ul>
    </div>
  );
}
