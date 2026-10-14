"use client";

import { useLocale, useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { StateTag } from "@/features/shell/ui/StateTag";
import { Banner } from "@/features/shell/ui/Tags";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import type { AdminLevel, DataParams, DetailResponse, MapDataSource, Selection } from "../api/types";
import { breakdownEntries, DEFAULT_MIN_COUNT, formatCount, formatDateTime, formatValue } from "../lib/format";

export interface NationalSummary {
  /** Units sorted by value, highest first (already limited to the first six). */
  top: { code: string; name: string; value: number }[];
  indicatorLabel: string;
  unit: string;
  kind: "count" | "rate";
}

export interface DetailPanelProps {
  source: MapDataSource;
  selection: Selection;
  params: DataParams;
  level: AdminLevel;
  country: string;
  national: NationalSummary | null;
  onClose: () => void;
}

function Sparkline({ points, label }: { points: { date: string; value: number }[]; label: string }) {
  const w = 280;
  const h = 56;
  if (points.length === 0) return null;
  const values = points.map((p) => p.value);
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const x = (i: number) => (points.length === 1 ? w / 2 : (i / (points.length - 1)) * (w - 8) + 4);
  const y = (v: number) => h - 6 - ((v - min) / span) * (h - 12);
  const path = points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join(" ");
  const last = points[points.length - 1] as { date: string; value: number };
  return (
    <svg className="map-spark" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label}>
      <path d={path} fill="none" stroke="var(--brand)" strokeWidth={2} />
      <rect x={x(points.length - 1) - 3} y={y(last.value) - 3} width={6} height={6} fill="var(--brand)" />
    </svg>
  );
}

function StateBar({ detail }: { detail: DetailResponse }) {
  const t = useTranslations("map.panel");
  const locale = useLocale();
  const min = detail.minCount ?? DEFAULT_MIN_COUNT;
  const entries = breakdownEntries(detail.stateBreakdown);
  const total = entries.reduce((s, e) => s + e.count, 0);
  return (
    <div>
      <h4 className="map-panel-h">{t("byState")}</h4>
      <div className="map-statebar" aria-hidden="true">
        {entries
          .filter((e) => e.count > 0)
          .map((e) => (
            <span key={e.state} data-state={e.state} style={{ width: `${(e.count / Math.max(1, total)) * 100}%` }} />
          ))}
      </div>
      <ul className="map-statelist">
        {entries.map((e) => (
          <li key={e.state}>
            <StateTag state={e.state} />
            <span className="num">{formatCount(e.count, locale, min)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Active when the last record is more recent than the silence delay of the project; the word carries the status, not the colour. */
export function siteActivity(detail: Pick<DetailResponse, "lastSubmissionAt" | "silentAfterHours">, now = Date.now()): "active" | "silent" | "never" | null {
  if (detail.lastSubmissionAt === undefined) return null;
  if (detail.lastSubmissionAt === null) return "never";
  const at = new Date(detail.lastSubmissionAt).getTime();
  if (Number.isNaN(at)) return null;
  return now - at <= (detail.silentAfterHours ?? 48) * 3_600_000 ? "active" : "silent";
}

function SiteActivity({ detail }: { detail: DetailResponse }) {
  const t = useTranslations("map.panel");
  const locale = useLocale();
  const status = siteActivity(detail);
  if (status === null) return null;
  return (
    <p className="map-activity" data-status={status}>
      <span className="map-activity-dot" aria-hidden="true" />
      <strong>{t(`status.${status}`, { hours: detail.silentAfterHours ?? 48 })}</strong>
      {detail.lastSubmissionAt ? <span className="small"> · {t("lastSubmission", { datetime: formatDateTime(detail.lastSubmissionAt, locale) })}</span> : null}
    </p>
  );
}

function DetailBody({ detail }: { detail: DetailResponse }) {
  const t = useTranslations("map.panel");
  const locale = useLocale();
  const min = detail.minCount ?? DEFAULT_MIN_COUNT;
  const first = detail.trend[0];
  const last = detail.trend[detail.trend.length - 1];
  const dateFmt = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, { day: "2-digit", month: "2-digit", timeZone: "UTC" });
  const shortDate = (iso: string) => dateFmt.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
  const empty = detail.recordCount === 0 && detail.value === null;
  return (
    <div className="map-panel-body">
      <p className="map-panel-value">
        <span className="tiny">{detail.indicator.label}</span>
        <span className="num map-panel-big">{formatValue(detail.value, detail.indicator.kind, locale, min)}</span>
        <span className="small"> {detail.indicator.unit}</span>
      </p>
      {detail.kind === "site" ? <SiteActivity detail={detail} /> : null}
      {detail.alerts && detail.alerts.count > 0 ? (
        <Banner tone="danger">
          <strong>{t("alerts", { count: detail.alerts.count })}</strong>
          {detail.alerts.critical > 0 ? ` · ${t("alertsCritical", { count: detail.alerts.critical })}` : ""}
        </Banner>
      ) : null}
      {empty ? (
        <p>{t("noFlow")}</p>
      ) : (
        <>
          <div>
            <h4 className="map-panel-h">{detail.kind === "site" ? t("trend30") : t("trend")}</h4>
            <Sparkline
              points={detail.trend}
              label={t("trendAlt", { indicator: detail.indicator.label, from: first ? shortDate(first.date) : "", to: last ? shortDate(last.date) : "" })}
            />
          </div>
          <div>
            <h4 className="map-panel-h">{t("latest")}</h4>
            <ul className="map-latest">
              {detail.latest.map((item) => (
                <li key={item.at}>
                  <span className="small">{formatDateTime(item.at, locale)}</span>
                  <span className="num">{formatValue(item.value, detail.indicator.kind, locale, min)}</span>
                </li>
              ))}
            </ul>
          </div>
          <p className="map-panel-records">
            <span className="small">{t("records")}</span> <strong className="num">{formatCount(detail.recordCount, locale, min)}</strong>
          </p>
          <StateBar detail={detail} />
        </>
      )}
      <p className="tiny">{t("lastUpdate", { datetime: formatDateTime(detail.lastUpdate, locale) })}</p>
      {detail.kind === "site" && detail.siteHref ? (
        <a href={detail.siteHref} className="ui-btn" data-variant="secondary">
          {t("openSite")}
        </a>
      ) : null}
    </div>
  );
}

/** Side panel (R-MP-5): national summary, district/region or site detail, aggregates only (R-NF-13). */
export function DetailPanel({ source, selection, params, level, country, national, onClose }: DetailPanelProps) {
  const t = useTranslations("map.panel");
  const locale = useLocale();
  const query = useQuery({
    queryKey: ["map", "detail", selection, params, level],
    enabled: selection !== null,
    queryFn: ({ signal }) =>
      selection?.kind === "site" ? source.getSiteDetail(selection.id, params, signal) : source.getUnitDetail((selection as { code: string }).code, { ...params, level }, signal),
    placeholderData: (previous) => previous,
  });

  return (
    <aside className="ui-card map-panel" aria-label={t("title")} aria-live="polite">
      {selection === null ? (
        <>
          <h3>{t("national", { country })}</h3>
          {national && national.top.length > 0 ? (
            <ol className="map-bars">
              {national.top.map((u) => {
                const max = Math.max(...national.top.map((x) => x.value), 1);
                return (
                  <li key={u.code}>
                    <span>{u.name}</span>
                    <span className="map-bar" aria-hidden="true">
                      <span style={{ width: `${(u.value / max) * 100}%` }} />
                    </span>
                    <span className="num">{formatValue(u.value, national.kind, locale)}</span>
                  </li>
                );
              })}
            </ol>
          ) : null}
          <p className="small">{t("nationalHint")}</p>
        </>
      ) : (
        <>
          <div className="map-panel-head">
            <h3>
              <span className="tiny">{selection.kind === "site" ? t("kindSite") : t("kindUnit")}</span>
              <br />
              {query.data?.name ?? (selection.kind === "unit" ? selection.code : selection.id)}
            </h3>
            <button type="button" className="ui-btn" data-size="sm" onClick={onClose}>
              {t("close")}
            </button>
          </div>
          {query.isPending ? <LoadingState rows={4} /> : null}
          {query.isError ? <ErrorState message={t("error")} onRetry={() => void query.refetch()} /> : null}
          {query.data ? <DetailBody detail={query.data} /> : null}
        </>
      )}
    </aside>
  );
}
