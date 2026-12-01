"use client";

import { useMemo } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useAlertCounts, useIndicators, useWidgetQuery } from "../api/hooks";
import { ROLE_CODES } from "../lib/arrange";
import { BRIEF_COMPARE_DAYS, trendOf, validatedPercent } from "../lib/brief";
import { useDashboardContext } from "../lib/context";
import { buildSpec } from "../lib/filters";
import { localized } from "../lib/localized";

/**
 * The situation in three sentences, above the default dashboard: open alerts first, then the headline figure of the
 * period with its trend over the last week, then how fresh and how validated the figures are. A decision maker reads
 * the conclusion here; the blocks underneath hold the detail. Nothing is shown for a project without the headline
 * indicator, and each sentence is left out rather than guessed when its figure is missing or masked.
 */
export function SituationBrief() {
  const t = useTranslations("dsb.ref.brief");
  const format = useFormatter();
  const locale = useLocale();
  const ctx = useDashboardContext();
  const indicators = useIndicators(ctx.projectId);
  const headline = indicators.data?.find((i) => i.code === ROLE_CODES.observed);
  const spec = useMemo(
    () => buildSpec(ctx.projectId, { indicatorId: headline?.id, filters: {}, options: { compareDays: BRIEF_COMPARE_DAYS } }, ctx.filters, ctx.now, ctx.scope),
    [ctx.projectId, headline?.id, ctx.filters, ctx.now, ctx.scope],
  );
  const figure = useWidgetQuery(spec, Boolean(headline));
  const alerts = useAlertCounts(ctx.projectId, Boolean(headline));
  if (!headline) return null;

  const result = figure.data;
  const value = result && !result.suppressed ? result.value : null;
  const trend = result && !result.suppressed ? trendOf(result.deltaPct) : null;
  const delta = result?.deltaPct ?? null;
  const pct = delta === null ? "" : format.number(Math.abs(delta) / 100, { style: "percent", maximumFractionDigits: 1 });
  const counts = alerts.data;
  if (!result && !counts) return null;

  return (
    <section className="ui-card dsb-brief" aria-labelledby="dsb-brief-title">
      <h2 id="dsb-brief-title">{t("title")}</h2>
      <ul>
        {counts ? (
          <li data-level={counts.critical > 0 ? "critical" : counts.open > 0 ? "open" : "none"}>
            <span className="dsb-brief-mark" aria-hidden="true">
              {counts.open > 0 ? "!" : "✓"}
            </span>
            <span>
              {counts.open === 0
                ? t("noAlerts")
                : counts.critical > 0
                  ? t("alerts", { count: counts.open, critical: counts.critical })
                  : t("alertsPlain", { count: counts.open })}
            </span>
          </li>
        ) : null}
        {value !== null && value !== undefined ? (
          <li>
            <span className="dsb-brief-mark" aria-hidden="true">
              {trend === "up" ? "↗" : trend === "down" ? "↘" : "→"}
            </span>
            <span>
              {t("headline", { name: localized(headline.label, locale, headline.code), value: format.number(value) })}{" "}
              {trend === "up" ? t("trendUp", { days: BRIEF_COMPARE_DAYS, pct }) : null}
              {trend === "down" ? t("trendDown", { days: BRIEF_COMPARE_DAYS, pct }) : null}
              {trend === "flat" ? t("trendFlat", { days: BRIEF_COMPARE_DAYS }) : null}
            </span>
          </li>
        ) : null}
        {result ? (
          <li>
            <span className="dsb-brief-mark" aria-hidden="true">
              i
            </span>
            <span>
              {t("freshness", {
                date: format.dateTime(new Date(result.asOf), { dateStyle: "short", timeStyle: "short" }),
                percent: format.number(validatedPercent(result.provisionalShare) / 100, { style: "percent" }),
              })}
            </span>
          </li>
        ) : null}
      </ul>
    </section>
  );
}
