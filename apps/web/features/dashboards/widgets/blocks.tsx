"use client";

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { StateTag } from "@/features/shell/ui/StateTag";
import { Button } from "@/features/shell/ui/Button";
import { useAlertCounts, useIndicators, useSiteSummary } from "../api/hooks";
import { sparklineValues, timeSeriesOption } from "../charts/options";
import { EChart } from "../charts/EChart";
import { ROLE_CODES, splitBySex, type Arrangement } from "../lib/arrange";
import { useDashboardContext } from "../lib/context";
import { resolvePeriod, scopePeriod } from "../lib/filters";
import { formatIsoDay, formatIsoRange, largestRemainder, provisionalPercent } from "../lib/format";
import { localized } from "../lib/localized";
import { parseZone } from "../lib/zone";
import type { QueryResult, WidgetConfig } from "../types";
import { BarRows, Delta, KpiCard, Ring, SeriesTable, Sparkline, SplitBar, type BarRowItem } from "../ui/primitives";
import { WidgetMenu } from "../ui/WidgetFrame";
import { useOptionContext } from "./bodies";
import { useResolved, useResolvedMany, type Resolved } from "./useResolved";

/** Sparkline of the national panel: the same indicator over the whole period, one value per day. */
const SPARK_PATCH: Partial<WidgetConfig> = { groupBy: "time", step: "day", filters: {}, options: {} };
const SEX_PATCH: Partial<WidgetConfig> = { groupBy: "field", groupField: "sex", filters: {}, options: {} };

/** Reports the provisional share of a result to the page banner (R-VW-1) while the block is mounted. */
function useReportShare(id: string | undefined, result: QueryResult | undefined) {
  const { reportState } = useDashboardContext();
  const share = result ? result.provisionalShare : null;
  useEffect(() => {
    if (!id) return;
    reportState(id, share);
    return () => reportState(id, null);
  }, [reportState, id, share]);
}

/** Oldest timestamp and highest provisional share of a group of results, for the footer of a block (R-DB-6). */
function blockMeta(results: (QueryResult | undefined)[]): { asOf: string; share: number } | null {
  const done = results.filter((r): r is QueryResult => Boolean(r));
  if (done.length === 0) return null;
  const asOf = done.map((r) => r.asOf).sort()[0] as string;
  return { asOf, share: Math.max(...done.map((r) => r.provisionalShare ?? 0)) };
}

function BlockFooter({ results }: { results: (QueryResult | undefined)[] }) {
  const tc = useTranslations("common");
  const format = useFormatter();
  const meta = blockMeta(results);
  if (!meta) return null;
  const percent = provisionalPercent(meta.share);
  return (
    <p className="dsb-block-foot tiny">
      {tc("lastUpdate", { date: format.dateTime(new Date(meta.asOf), { dateStyle: "short", timeStyle: "short" }) })}
      {" · "}
      {tc("provisionalShare", { percent: format.number(percent / 100, { style: "percent" }) })}
    </p>
  );
}

function StateBadge({ results }: { results: (QueryResult | undefined)[] }) {
  const meta = blockMeta(results);
  if (!meta) return null;
  return <StateTag state={provisionalPercent(meta.share) > 0 ? "provisional" : "validated"} />;
}

function Retry({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations("dsb.ref");
  return (
    <div role="alert" className="dsb-block-error tiny">
      {t("error")}{" "}
      <Button size="sm" onClick={onRetry}>
        {t("retry")}
      </Button>
    </div>
  );
}

function Skeleton({ height = 48 }: { height?: number }) {
  const tc = useTranslations("common");
  return (
    <div role="status" aria-live="polite">
      <span className="sr-only">{tc("loading")}</span>
      <div className="ui-skeleton" style={{ height }} />
    </div>
  );
}

/** Actions of a section (drill-down, export): quiet until the card is hovered or focused, always reachable by keyboard. */
function Menu({ r, always }: { r: Resolved; always?: boolean }) {
  return (
    <span className="dsb-menu-wrap" data-always={always ? "" : undefined}>
      <WidgetMenu widgetId={r.widget.id} title={r.title} spec={r.spec} disabled={!r.result} />
    </span>
  );
}

function Card({ id, title, aside, children, className }: { id: string; title: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`dsb-card ${className ?? ""}`} aria-labelledby={id}>
      <header className="dsb-card-head">
        <h2 id={id} className="dsb-card-title">
          {title}
        </h2>
        <div className="dsb-card-aside">{aside}</div>
      </header>
      {children}
    </section>
  );
}

function plainUnit(unit: string | null | undefined): string | null {
  return unit && unit.length <= 2 ? unit : null;
}

function BigValue({ result }: { result: QueryResult }) {
  const format = useFormatter();
  const t = useTranslations("dsb.widget");
  if (result.suppressed) return <span title={t("suppressedLong")}>{t("suppressed", { min: result.minCount ?? 5 })}</span>;
  if (result.value === null || result.value === undefined) return <>-</>;
  const unit = plainUnit(result.unit);
  return (
    <>
      {format.number(result.value, { maximumFractionDigits: 2 })}
      {unit ? <span className="dsb-unit">{`\u202f${unit}`}</span> : null}
    </>
  );
}

// ------------------------------------------------------------------------------------------------ key figures

/** Pictogram of a key figure by the role of its indicator; a figure with another role has none. */
const KPI_ICONS: Record<string, { path: string; tone: "brand" | "success" | "danger" }> = {
  [ROLE_CODES.observed]: { tone: "success", path: "M13 4.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM9 21l2-6-2-2 1-5 3 3 3 1M10 8L6 9.5v3M13 15l3 2v4" },
  [ROLE_CODES.activePoints]: { tone: "brand", path: "M12 21s7-6.1 7-11a7 7 0 1 0-14 0c0 4.9 7 11 7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z" },
  [ROLE_CODES.interviews]: { tone: "success", path: "M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5" },
  [ROLE_CODES.openAlerts]: { tone: "danger", path: "M12 4l9 16H3zM12 10v4M12 17v.5" },
};

function Figure({ widget, observed, iconed = false }: { widget: WidgetConfig; observed?: WidgetConfig; iconed?: boolean }) {
  const t = useTranslations("dsb.ref");
  const format = useFormatter();
  const locale = useLocale();
  const { projectId } = useDashboardContext();
  const indicators = useIndicators(projectId);
  const r = useResolved(widget);
  const code = indicators.data?.find((i) => i.id === widget.indicatorId || i.code === widget.indicatorId)?.code;
  const obs = useResolved(code === ROLE_CODES.exits ? observed : undefined);
  const sexIndicator = indicators.data?.find((i) => i.code === ROLE_CODES.sex);
  const sexPatch = useMemo(() => ({ ...SEX_PATCH, indicatorId: sexIndicator?.id }), [sexIndicator?.id]);
  const sex = useResolved(code === ROLE_CODES.interviews && sexIndicator ? widget : undefined, sexPatch);
  const zone = useSiteSummary(code === ROLE_CODES.activePoints ? projectId : undefined);
  const alerts = useAlertCounts(projectId, code === ROLE_CODES.openAlerts);
  useReportShare(widget.id, r?.result);

  if (!r) return null;
  const result = r.result;
  let sub: ReactNode = null;
  if (result && !result.suppressed && result.value !== null && result.value !== undefined) {
    if (code === ROLE_CODES.observed && r.spec.to) sub = t("sub.cumulative", { date: formatIsoDay(r.spec.to, locale, { day: "2-digit", month: "2-digit" }) });
    else if (code === ROLE_CODES.exits && obs?.result?.value) sub = t("sub.shareOfMovements", { share: Math.round((result.value / obs.result.value) * 100) });
    else if (code === ROLE_CODES.interviews) {
      const female = sex?.result?.series?.[0]?.points.find((p) => p.x === "female" || p.x === "f")?.y;
      if (female !== null && female !== undefined && result.value > 0)
        sub = t("sub.women", { count: format.number(female), share: Math.round((female / result.value) * 100) });
    } else if (code === ROLE_CODES.activePoints) {
      const z = parseZone(localized(zone.data?.zone, locale));
      if (z) sub = z.hub && z.region ? `${z.hub} · ${z.region}` : z.text;
    } else if (code === ROLE_CODES.openAlerts && alerts.data && alerts.data.critical > 0) sub = t("sub.critical", { count: alerts.data.critical });
  }
  const days = widget.options.compareDays;
  const delta =
    result && !result.suppressed && result.deltaPct !== null && result.deltaPct !== undefined ? (
      <>
        <Delta pct={result.deltaPct} favourable={widget.options.favourable} />
        {days ? <span className="dsb-kpi-over"> {t("sub.overDays", { days })}</span> : null}
      </>
    ) : undefined;

  return (
    <KpiCard
      label={r.title}
      icon={iconed && code ? KPI_ICONS[code] : undefined}
      menu={<Menu r={r} />}
      value={r.status === "loading" ? <Skeleton height={28} /> : r.status === "error" || !result ? "-" : <BigValue result={result} />}
      delta={delta}
      sub={sub}
    />
  );
}

/** Key figures on one line: up to six columns, whatever the width of each stored widget. */
/**
 * `reference`: the whole row of the composition when `a.strip` is only a part of it, so that a share (exits among the
 * observed travellers) still finds its base.
 */
export function KpiStrip({ a, iconed = false, reference }: { a: Arrangement; iconed?: boolean; reference?: WidgetConfig[] }) {
  const t = useTranslations("dsb.ref");
  const { projectId } = useDashboardContext();
  const indicators = useIndicators(projectId);
  const observed = (reference ?? a.strip).find((w) => indicators.data?.find((i) => i.id === w.indicatorId || i.code === w.indicatorId)?.code === ROLE_CODES.observed);
  const results = useResolvedMany(a.strip);
  const style = { "--dsb-cols": Math.min(Math.max(a.strip.length, 1), 6) } as CSSProperties;
  return (
    <section aria-label={t("kpisAria")}>
      <div className="dsb-kpirow" style={style}>
        {a.strip.map((w) => (
          <Figure key={w.id} widget={w} observed={observed} iconed={iconed} />
        ))}
      </div>
      <BlockFooter results={results} />
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ national panel

function useShareRows(r: Resolved | null): BarRowItem[] {
  const t = useTranslations("dsb.ref");
  const tw = useTranslations("dsb.widget");
  const format = useFormatter();
  const locale = useLocale();
  const points = r?.result?.series?.[0]?.points ?? [];
  const shares = largestRemainder(points.map((p) => (p.y ?? 0) as number));
  const max = Math.max(1, ...points.map((p) => p.y ?? 0));
  return points.map((p, i) => {
    const label = p.label ? localized(p.label, locale, p.x) : p.x;
    return {
      key: p.x,
      label,
      valueText: p.y === null || p.suppressed ? tw("suppressed", { min: r?.result?.minCount ?? 5 }) : `${shares[i]} %`,
      fill: p.y === null ? 0 : ((p.y as number) / max) * 100,
      aria: p.y === null ? undefined : t("shareAria", { label, count: format.number(p.y as number), share: shares[i] ?? 0 }),
    };
  });
}

/** "Madagascar, national view": movements of the last day with their trend, and the main regions of origin. */
export function NationalPanel({ a }: { a: Arrangement }) {
  const t = useTranslations("dsb.ref");
  const format = useFormatter();
  const locale = useLocale();
  const day = useResolved(a.day);
  const spark = useResolved(a.day, SPARK_PATCH);
  // Without a typed title, the figure of the day is named after its indicator and dated in the interface language.
  const { scope } = useDashboardContext();
  // With a round in focus the figure "of the day" is the one the query really asked for (see scopePeriod).
  const dayEnd = a.day ? scopePeriod(resolvePeriod(a.day.filters.period), scope).to : undefined;
  const dayTitle =
    day && a.day && !a.day.title.trim() && day.title && dayEnd
      ? t("national.dayTitle", { label: day.title, date: formatIsoDay(dayEnd, locale, { day: "2-digit", month: "2-digit" }) })
      : day?.title;
  const origin = useResolved(a.origin);
  useReportShare(a.day?.id, day?.result);
  useReportShare(a.origin?.id, origin?.result);
  const rows = useShareRows(origin);
  const values = sparklineValues(spark?.result?.series?.[0]);
  const results = [day?.result, origin?.result];

  return (
    <Card id="dsb-national" title={t("national.title")} aside={<StateBadge results={results} />} className="dsb-national">
      {day ? (
        <div className="dsb-national-day">
          <div className="dsb-national-row">
            <span>{dayTitle}</span>
            <strong className="num dsb-national-value">
              {day.result ? <BigValue result={day.result} /> : day.status === "error" ? <Retry onRetry={day.refetch} /> : <Skeleton height={26} />}
            </strong>
            <Menu r={day} />
          </div>
          {values.length > 1 ? (
            <Sparkline
              values={values}
              label={t("national.sparkAria", {
                min: format.number(Math.min(...values)),
                max: format.number(Math.max(...values)),
                last: format.number(values[values.length - 1] as number),
              })}
            />
          ) : null}
        </div>
      ) : null}
      {origin ? (
        <div className="dsb-national-origin">
          <div className="dsb-national-row">
            <h3 className="dsb-subtitle">{origin.title}</h3>
            <Menu r={origin} />
          </div>
          {origin.status === "loading" ? <Skeleton height={120} /> : origin.status === "error" ? <Retry onRetry={origin.refetch} /> : <BarRows items={rows} />}
        </div>
      ) : null}
      <BlockFooter results={results} />
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ data quality

function QualityCell({ widget }: { widget: WidgetConfig }) {
  const r = useResolved(widget);
  useReportShare(widget.id, r?.result);
  if (!r) return null;
  return (
    <div className="dsb-quality-cell">
      <div className="dsb-kpi-menu">
        <Menu r={r} />
      </div>
      <div className="dsb-kpi-label">{r.title}</div>
      <div className="dsb-kpi-value num">
        {r.result ? <BigValue result={r.result} /> : r.status === "error" ? <Retry onRetry={r.refetch} /> : <Skeleton height={26} />}
      </div>
    </div>
  );
}

export function QualityBlock({ a }: { a: Arrangement }) {
  const t = useTranslations("dsb.ref");
  const results = useResolvedMany(a.quality);
  return (
    <Card id="dsb-quality" title={t("quality.title")} aside={<span className="tiny dsb-plan">{t("quality.plan")}</span>}>
      <div className="dsb-quality">
        {a.quality.map((w) => (
          <QualityCell key={w.id} widget={w} />
        ))}
      </div>
      <BlockFooter results={results} />
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ flows

/** Flows recorded at the entry points: one line per direction, with axes, legend and a marker on the last date. */
export function FlowsBlock({ a }: { a: Arrangement }) {
  const t = useTranslations("dsb.ref");
  const tf = useTranslations("dsb.frame");
  const locale = useLocale();
  const r = useResolved(a.flows);
  useReportShare(a.flows?.id, r?.result);
  const [showTable, setShowTable] = useState(false);
  // A typed title wins; otherwise the translated title of the block (a stored title has a single language).
  const title = (a.flows?.title.trim() ? r?.title : undefined) || t("flows.title");
  const ctx = useOptionContext(r?.result, title);
  const series = useMemo(() => r?.result?.series ?? [], [r?.result?.series]);
  const option = useMemo(() => timeSeriesOption(series, ctx, { flows: true }), [series, ctx]);
  if (!r) return null;
  return (
    <Card
      id="dsb-flows"
      title={title}
      aside={
        <>
          <span className="tiny dsb-plan">{formatIsoRange(r.spec.from, r.spec.to, locale)}</span>
          <StateBadge results={[r.result]} />
          {r.result ? (
            <Button size="sm" aria-pressed={showTable} onClick={() => setShowTable((v) => !v)}>
              {showTable ? tf("showChart") : tf("showTable")}
            </Button>
          ) : null}
          <Menu r={r} always />
        </>
      }
    >
      {r.status === "loading" ? (
        <Skeleton height={280} />
      ) : r.status === "error" ? (
        <Retry onRetry={r.refetch} />
      ) : showTable ? (
        <SeriesTable series={series} caption={title} suppressedLabel={ctx.suppressedLabel} />
      ) : (
        <EChart option={option} label={title} height={300} />
      )}
      <BlockFooter results={[r.result]} />
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ travellers profile

export function ProfileBlock({ a }: { a: Arrangement }) {
  const t = useTranslations("dsb.ref");
  const format = useFormatter();
  const locale = useLocale();
  const direction = useResolved(a.direction);
  const demographic = useResolved(a.demographic);
  const transport = useResolved(a.transport);
  useReportShare(a.direction?.id, direction?.result);
  useReportShare(a.demographic?.id, demographic?.result);
  useReportShare(a.transport?.id, transport?.result);
  const transportRows = useShareRows(transport);

  const dirPoints = (direction?.result?.series?.[0]?.points ?? []).filter((p) => p.y !== null && !p.suppressed);
  const dirShares = largestRemainder(dirPoints.map((p) => p.y as number));
  const slices = dirPoints.map((p, i) => ({ key: p.x, label: p.label ? localized(p.label, locale, p.x) : p.x, share: dirShares[i] ?? 0 }));
  const interviews = dirPoints.reduce((n, p) => n + (p.y as number), 0);
  const bands = splitBySex(
    (demographic?.result?.series?.[0]?.points ?? []).map((p) => ({ x: p.x, label: p.label ? localized(p.label, locale, p.x) : undefined, y: p.suppressed ? null : p.y })),
  );
  const results = [direction?.result, demographic?.result, transport?.result];

  return (
    <Card
      id="dsb-profile"
      title={t("profile.title")}
      aside={
        <>
          {interviews > 0 ? <span className="tiny dsb-plan">{t("profile.interviews", { count: format.number(interviews) })}</span> : null}
          <StateBadge results={results} />
        </>
      }
    >
      <div className="dsb-profile-grid">
        {direction ? (
          <section aria-labelledby="dsb-p-dir">
            <div className="dsb-national-row">
              <h3 id="dsb-p-dir" className="dsb-subtitle">
                {t("profile.direction")}
              </h3>
              <Menu r={direction} />
            </div>
            {direction.status === "loading" ? (
              <Skeleton height={92} />
            ) : direction.status === "error" ? (
              <Retry onRetry={direction.refetch} />
            ) : (
              <Ring slices={slices} label={t("profile.ringAria", { text: slices.map((s) => `${s.label} ${s.share} %`).join(", ") })} />
            )}
          </section>
        ) : null}
        {demographic ? (
          <section aria-labelledby="dsb-p-demo" className="dsb-demog">
            <div className="dsb-national-row">
              <h3 id="dsb-p-demo" className="dsb-subtitle">
                {t("profile.demographic")}
              </h3>
              <Menu r={demographic} />
            </div>
            {demographic.status === "loading" ? (
              <Skeleton height={92} />
            ) : demographic.status === "error" ? (
              <Retry onRetry={demographic.refetch} />
            ) : (
              <>
                <p className="tiny dsb-sexkey">{t("profile.sexKey")}</p>
                {bands.map((b) => {
                  const [f, m] = largestRemainder([b.female, b.male]) as [number, number];
                  return (
                    <div key={b.key} className="dsb-band">
                      <div className="tiny">{b.label}</div>
                      <SplitBar female={b.female} male={b.male} label={t("profile.splitAria", { band: b.label, female: f, male: m })} />
                    </div>
                  );
                })}
              </>
            )}
          </section>
        ) : null}
      </div>
      {transport ? (
        <section aria-labelledby="dsb-p-tr" className="dsb-transport">
          <div className="dsb-national-row">
            <h3 id="dsb-p-tr" className="dsb-subtitle">
              {t("profile.transport")}
            </h3>
            <Menu r={transport} />
          </div>
          {transport.status === "loading" ? <Skeleton height={80} /> : transport.status === "error" ? <Retry onRetry={transport.refetch} /> : <BarRows items={transportRows} />}
        </section>
      ) : null}
      <BlockFooter results={results} />
    </Card>
  );
}
