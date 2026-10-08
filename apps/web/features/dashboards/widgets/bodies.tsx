"use client";

import { useMemo, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { barOption, donutOption, gaugeOption, timeSeriesOption, type OptionContext } from "../charts/options";
import { useChartColors } from "../charts/theme";
import { EChart } from "../charts/EChart";
import { localized } from "../lib/localized";
import type { QueryResult, WidgetConfig } from "../types";
import { Delta, KpiCard, SeriesTable } from "../ui/primitives";

/** Shared formatting context for the chart builders (locale numbers and dates, theme colours). */
export function useOptionContext(result: QueryResult | undefined, ariaLabel: string): OptionContext {
  const format = useFormatter();
  const locale = useLocale();
  const t = useTranslations("dsb.widget");
  const colors = useChartColors();
  const min = result?.minCount ?? 5;
  return useMemo(
    () => ({
      colors,
      locale,
      ariaLabel,
      unit: result?.unit,
      formatNumber: (n: number) => format.number(n, { maximumFractionDigits: 2 }),
      formatDate: (iso: string) =>
        /^\d{4}-\d{2}/.test(iso) ? format.dateTime(new Date(iso), { day: "2-digit", month: "2-digit" }) : iso,
      suppressedLabel: t("suppressed", { min }),
    }),
    [colors, locale, ariaLabel, result?.unit, min, format, t],
  );
}

export function KeyFigureBody({ widget, result, label }: { widget: WidgetConfig; result: QueryResult; label: string }) {
  const format = useFormatter();
  const t = useTranslations("dsb.widget");
  const min = result.minCount ?? 5;
  const value =
    result.suppressed || result.value === null || result.value === undefined ? null : result.value;
  return (
    <KpiCard
      label={label}
      value={
        result.suppressed ? (
          <span title={t("suppressedLong")}>{t("suppressed", { min })}</span>
        ) : value === null ? (
          "-"
        ) : (
          <>
            {format.number(value, { maximumFractionDigits: 2 })}
            {result.unit ? <span className="dsb-unit"> {result.unit}</span> : null}
          </>
        )
      }
      delta={
        result.deltaPct !== null && result.deltaPct !== undefined && !result.suppressed ? (
          <Delta pct={result.deltaPct} favourable={widget.options.favourable} />
        ) : undefined
      }
      sub={result.base !== undefined ? t("base", { count: format.number(result.base) }) : undefined}
    />
  );
}

export type ChartKind = "timeSeries" | "bar" | "stackedBar" | "donut";

/** Chart widgets share one body: a chart plus its data table, toggled from the frame (accessible alternative). */
export function ChartBody({
  kind,
  horizontal,
  result,
  showTable,
  caption,
}: {
  kind: ChartKind;
  horizontal?: boolean;
  result: QueryResult;
  showTable: boolean;
  caption: string;
}) {
  const t = useTranslations("dsb.widget");
  const series = result.series ?? [];
  const ctx = useOptionContext(result, caption);
  const option = useMemo(() => {
    if (kind === "timeSeries") return timeSeriesOption(series, ctx);
    if (kind === "donut") return donutOption(series, ctx);
    return barOption(series, ctx, { stacked: kind === "stackedBar", horizontal });
  }, [kind, series, ctx, horizontal]);

  if (showTable) return <SeriesTable series={series} caption={caption} suppressedLabel={ctx.suppressedLabel} />;
  return (
    <>
      <EChart option={option} label={caption} height={kind === "donut" ? 300 : 260} />
      {result.suppressed ? <p className="tiny">{t("suppressedLong")}</p> : null}
    </>
  );
}

export function GaugeBody({ widget, result, label }: { widget: WidgetConfig; result: QueryResult; label: string }) {
  const t = useTranslations("dsb.widget");
  const format = useFormatter();
  const min = widget.options.gaugeMin ?? 0;
  const max = widget.options.gaugeMax ?? 100;
  const ctx = useOptionContext(result, label);
  const value = result.suppressed ? null : (result.value ?? null);
  const option = useMemo(() => gaugeOption(value, min, max, ctx), [value, min, max, ctx]);
  return (
    <>
      <EChart option={option} label={label} height={220} />
      <p className="tiny" style={{ textAlign: "center" }}>
        {result.suppressed
          ? t("suppressedLong")
          : value === null
            ? "-"
            : t("gaugeRange", { value: format.number(value), min: format.number(min), max: format.number(max) })}
      </p>
    </>
  );
}

export function TableBody({ result, caption }: { result: QueryResult; caption: string }) {
  const format = useFormatter();
  const locale = useLocale();
  const t = useTranslations("dsb.widget");
  const columns = result.columns ?? [];
  const [sort, setSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(null);
  const rows = useMemo(() => {
    const list = [...(result.rows ?? [])];
    if (!sort) return list;
    return list.sort((a, b) => {
      const av = a[sort.key] ?? "";
      const bv = b[sort.key] ?? "";
      const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv), locale);
      return sort.dir === "asc" ? cmp : -cmp;
    });
  }, [result.rows, sort, locale]);

  return (
    <div className="ui-tablewrap dsb-scroll" tabIndex={0} role="region" aria-label={caption}>
      <table className="ui-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((c) => {
              const active = sort?.key === c.key;
              return (
                <th
                  key={c.key}
                  scope="col"
                  className={c.numeric ? "num" : undefined}
                  aria-sort={active ? (sort?.dir === "asc" ? "ascending" : "descending") : "none"}
                >
                  <button
                    type="button"
                    className="dsb-sort"
                    onClick={() => setSort({ key: c.key, dir: active && sort?.dir === "asc" ? "desc" : "asc" })}
                  >
                    {localized(c.label, locale, c.key)}
                    <span aria-hidden="true">{active ? (sort?.dir === "asc" ? " ▲" : " ▼") : ""}</span>
                    <span className="sr-only">{t("sortBy")}</span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {columns.map((c) => {
                const v = row[c.key];
                return (
                  <td key={c.key} className={c.numeric ? "num" : undefined}>
                    {v === null || v === undefined ? "-" : typeof v === "number" ? format.number(v) : v}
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

/** Free text is plain text: line breaks are kept, nothing is interpreted as HTML (no injection surface). */
export function TextBody({ text }: { text: string }) {
  return (
    <div className="dsb-text">
      {text.split(/\n{2,}/).map((para, i) => (
        <p key={i} style={{ whiteSpace: "pre-line" }}>
          {para}
        </p>
      ))}
    </div>
  );
}
