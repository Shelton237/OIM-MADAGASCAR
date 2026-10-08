import type { EChartsCoreOption } from "echarts/core";
import { largestRemainder } from "../lib/format";
import { localized } from "../lib/localized";
import type { Series } from "../types";
import { LINE_STYLES, type ChartColors } from "./theme";

export interface OptionContext {
  colors: ChartColors;
  locale: string;
  /** Localised number formatting (R-NF-18). */
  formatNumber: (n: number) => string;
  /** Short date for axis ticks. */
  formatDate: (iso: string) => string;
  unit?: string | null;
  /** Shown instead of a count the server hid (R-NF-13). */
  suppressedLabel: string;
  /** Translated text for the chart's accessible description. */
  ariaLabel?: string;
}

const FONT = 12;

function base(ctx: OptionContext): EChartsCoreOption {
  return {
    animation: false,
    textStyle: { fontFamily: "inherit", fontSize: FONT, color: ctx.colors.ink2 },
    color: ctx.colors.categories,
    // ECharts accessibility: ARIA description plus decal patterns, so colour never carries meaning alone.
    aria: { enabled: true, label: { enabled: true, description: ctx.ariaLabel }, decal: { show: true } },
    tooltip: {
      confine: true,
      backgroundColor: ctx.colors.ink,
      borderColor: ctx.colors.ink,
      textStyle: { color: ctx.colors.surface, fontSize: FONT + 1 },
    },
  };
}

function seriesName(s: Series, ctx: OptionContext): string {
  return localized(s.label, ctx.locale, s.key);
}

function categoriesOf(series: Series[], ctx: OptionContext): { keys: string[]; labels: string[] } {
  const keys: string[] = [];
  const labels = new Map<string, string>();
  for (const s of series) {
    for (const p of s.points) {
      if (!labels.has(p.x)) {
        keys.push(p.x);
        labels.set(p.x, p.label ? localized(p.label, ctx.locale, p.x) : p.x);
      }
    }
  }
  return { keys, labels: keys.map((k) => labels.get(k) as string) };
}

function valueAt(s: Series, key: string): number | null {
  const point = s.points.find((p) => p.x === key);
  return point && point.y !== null && !point.suppressed ? point.y : null;
}

export interface TimeSeriesOptions {
  /** Flow chart of the dashboard: first series dark, second light, legend on the left, marker on the last date. */
  flows?: boolean;
}

export function timeSeriesOption(series: Series[], ctx: OptionContext, opts: TimeSeriesOptions = {}): EChartsCoreOption {
  const { keys } = categoriesOf(series, ctx);
  const c = ctx.colors;
  // Light blue is the fourth categorical colour (--chart-4); dark blue is the deepest brand colour.
  const palette = opts.flows ? [c.brandDeep, c.categories[3] ?? c.series2] : [c.brand, c.series2, c.ok, c.brandDeep];
  const lastIndex = keys.length - 1;
  return {
    ...base(ctx),
    grid: { left: 8, right: 16, top: series.length > 1 ? 36 : 16, bottom: 8, containLabel: true },
    legend:
      series.length > 1
        ? { top: 0, left: opts.flows ? 0 : "center", icon: "roundRect", itemWidth: 14, itemHeight: 3, itemGap: 20, textStyle: { color: c.ink2, fontSize: FONT } }
        : undefined,
    tooltip: { ...(base(ctx).tooltip as object), trigger: "axis" },
    xAxis: {
      type: "category",
      data: keys.map((k) => ctx.formatDate(k)),
      axisLabel: { color: c.ink3, fontSize: FONT, hideOverlap: true, interval: opts.flows ? Math.max(0, Math.ceil(keys.length / 7) - 1) : "auto" },
      axisLine: { lineStyle: { color: c.line } },
      axisTick: { show: !opts.flows },
    },
    yAxis: {
      type: "value",
      min: opts.flows ? 0 : undefined,
      splitNumber: opts.flows ? 4 : undefined,
      axisLabel: { color: c.ink3, fontSize: FONT, formatter: (v: number) => ctx.formatNumber(v) },
      splitLine: { lineStyle: { color: c.line2 } },
    },
    series: series.map((s, i) => {
      const style = opts.flows ? { type: "solid", symbol: "circle" } : (LINE_STYLES[i % LINE_STYLES.length] as (typeof LINE_STYLES)[number]);
      const color = palette[i % palette.length] as string;
      const data = keys.map((k) => valueAt(s, k));
      const last = data[lastIndex];
      return {
        name: seriesName(s, ctx),
        type: "line",
        data,
        connectNulls: false,
        symbol: style.symbol,
        symbolSize: 6,
        showSymbol: !opts.flows && keys.length <= 60,
        lineStyle: { width: opts.flows ? 1.75 : 2, type: style.type, color },
        itemStyle: { color },
        // Repère de dernière date: dashed vertical line and a dot on the first series.
        markLine:
          opts.flows && i === 0 && lastIndex >= 0
            ? { silent: true, symbol: "none", label: { show: false }, lineStyle: { type: "dashed", color: c.warn, width: 1.5 }, data: [{ xAxis: lastIndex }] }
            : undefined,
        markPoint:
          opts.flows && i === 0 && lastIndex >= 0 && last !== null && last !== undefined
            ? { silent: true, symbol: "circle", symbolSize: 8, label: { show: false }, itemStyle: { color: c.brandDeep }, data: [{ coord: [lastIndex, last] }] }
            : undefined,
      };
    }),
  };
}

/** Points of a sparkline (no axes): numeric values in order, gaps and hidden cells dropped. */
export function sparklineValues(series: Series | undefined): number[] {
  return (series?.points ?? []).filter((p) => p.y !== null && !p.suppressed).map((p) => p.y as number);
}

export function barOption(
  series: Series[],
  ctx: OptionContext,
  opts: { stacked?: boolean; horizontal?: boolean } = {},
): EChartsCoreOption {
  const { keys, labels } = categoriesOf(series, ctx);
  const c = ctx.colors;
  const category = {
    type: "category",
    data: labels,
    inverse: Boolean(opts.horizontal),
    axisLabel: { color: c.ink3, fontSize: FONT, hideOverlap: false, interval: 0, width: 110, overflow: "break" },
    axisLine: { lineStyle: { color: c.line } },
  };
  const value = {
    type: "value",
    axisLabel: { color: c.ink3, fontSize: FONT, formatter: (v: number) => ctx.formatNumber(v) },
    splitLine: { lineStyle: { color: c.line2 } },
  };
  return {
    ...base(ctx),
    grid: { left: 8, right: 24, top: series.length > 1 ? 36 : 12, bottom: 8, containLabel: true },
    legend: series.length > 1 ? { top: 0, textStyle: { color: c.ink2, fontSize: FONT } } : undefined,
    tooltip: { ...(base(ctx).tooltip as object), trigger: "axis", axisPointer: { type: "shadow" } },
    xAxis: opts.horizontal ? value : category,
    yAxis: opts.horizontal ? category : value,
    series: series.map((s) => ({
      name: seriesName(s, ctx),
      type: "bar",
      stack: opts.stacked ? "total" : undefined,
      data: keys.map((k) => valueAt(s, k)),
      barMaxWidth: 36,
      label: {
        show: !opts.stacked && series.length === 1,
        position: opts.horizontal ? "right" : "top",
        color: c.ink,
        fontSize: FONT,
        formatter: (p: { value: number | null }) => (p.value === null ? ctx.suppressedLabel : ctx.formatNumber(p.value)),
      },
      emphasis: { focus: "series" },
    })),
  };
}

/** Percentages shown on a donut sum to exactly 100 (largest remainder). */
export function donutShares(values: number[]): number[] {
  return largestRemainder(values);
}

export function donutOption(series: Series[], ctx: OptionContext): EChartsCoreOption {
  const c = ctx.colors;
  const first = series[0];
  const points = (first?.points ?? []).filter((p) => p.y !== null && !p.suppressed && (p.y as number) > 0);
  const shares = donutShares(points.map((p) => p.y as number));
  return {
    ...base(ctx),
    tooltip: {
      ...(base(ctx).tooltip as object),
      trigger: "item",
      formatter: (p: { name: string; value: number; dataIndex: number }) =>
        `${p.name}: ${ctx.formatNumber(p.value)} (${shares[p.dataIndex] ?? 0} %)`,
    },
    legend: { bottom: 0, textStyle: { color: c.ink2, fontSize: FONT } },
    series: [
      {
        type: "pie",
        radius: ["52%", "76%"],
        center: ["50%", "46%"],
        avoidLabelOverlap: true,
        itemStyle: { borderColor: c.surface, borderWidth: 2 },
        label: {
          color: c.ink,
          fontSize: FONT,
          formatter: (p: { dataIndex: number }) => `${shares[p.dataIndex] ?? 0} %`,
        },
        data: points.map((p) => ({ name: p.label ? localized(p.label, ctx.locale, p.x) : p.x, value: p.y as number })),
      },
    ],
  };
}

export function gaugeOption(value: number | null, min: number, max: number, ctx: OptionContext): EChartsCoreOption {
  const c = ctx.colors;
  return {
    ...base(ctx),
    // Gauges are described by their value; patterns add nothing to a single arc.
    aria: { enabled: true, label: { enabled: true, description: ctx.ariaLabel } },
    series: [
      {
        type: "gauge",
        min,
        max,
        startAngle: 200,
        endAngle: -20,
        radius: "92%",
        center: ["50%", "62%"],
        progress: { show: true, width: 14, itemStyle: { color: c.brand } },
        axisLine: { lineStyle: { width: 14, color: [[1, c.line2]] } },
        pointer: { show: true, length: "60%", itemStyle: { color: c.brandDeep } },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: { color: c.ink3, fontSize: FONT, distance: 18, formatter: (v: number) => ctx.formatNumber(v) },
        detail: {
          valueAnimation: false,
          offsetCenter: [0, "34%"],
          fontSize: 24,
          fontWeight: 600,
          color: c.ink,
          formatter: (v: number) => `${ctx.formatNumber(v)}${ctx.unit ? ` ${ctx.unit}` : ""}`,
        },
        data: [{ value: value ?? 0 }],
      },
    ],
  };
}
