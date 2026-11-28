"use client";

import Link from "next/link";
import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { RecentActivity } from "@/features/home/RecentActivity";
import { DashboardGrid } from "../builder/DashboardGrid";
import { arrange, essentialStrip, isReferenceLayout, type Arrangement } from "../lib/arrange";
import type { MapSummary } from "../lib/context";
import type { Indicator, WidgetConfig } from "../types";
import { MapSlot } from "../widgets/WidgetRenderer";
import { FlowsBlock, KpiStrip, ProfileBlock } from "../widgets/blocks";
import { useResolvedMany } from "../widgets/useResolved";

/** The arrangement of a composition, or null when it does not hold enough of the reference blocks. */
export function useArrangement(widgets: WidgetConfig[], indicators: readonly Indicator[] | undefined): Arrangement | null {
  return useMemo(() => {
    if (!indicators) return null;
    const a = arrange(widgets, indicators);
    return isReferenceLayout(a) ? a : null;
  }, [widgets, indicators]);
}

/**
 * Entries and exits of the last day for the map: the exits are the movements of the day minus its entries
 * (every observed traveller is either an entry or an exit). The indicators are handed over too, so that the map
 * shows the figures of the day displayed by its time slider rather than those of the last day.
 */
function useDaySummary(a: Arrangement): MapSummary | null {
  const [movements, entries] = useResolvedMany([a.day, a.dayEntries].filter((w): w is WidgetConfig => Boolean(w)));
  if (!a.day || !a.dayEntries) return null;
  const total = movements?.value;
  const inbound = entries?.value;
  if (total === null || total === undefined || inbound === null || inbound === undefined) return null;
  const indicators = a.day.indicatorId && a.dayEntries.indicatorId ? { total: a.day.indicatorId, entries: a.dayEntries.indicatorId } : undefined;
  return { entries: inbound, exits: Math.max(0, total - inbound), ...(indicators ? { indicators } : {}) };
}

/**
 * Summary layout of the default dashboard (docs/design/maquettes-20261125/02-tableau-de-bord.webp): the essential key
 * figures, an overview map beside the trend, the breakdowns, and links to the screens that hold the detail. It is a
 * reading of the stored composition, which is left as it is: the other key figures, the national panel, the data
 * quality block and the traveller profile are shown by the map, collection and flows screens (DefaultBlocks).
 * Widgets that play no role keep the ordinary 12-column grid underneath.
 */
export function ReferenceLayout({ a, hubName, indicators }: { a: Arrangement; hubName?: string; indicators: readonly Indicator[] }) {
  const t = useTranslations("dsb.ref.summary");
  const summary = useDaySummary(a);
  const strip = useMemo(() => ({ ...a, strip: essentialStrip(a, indicators) }), [a, indicators]);
  // The age and sex pyramid is read with the traveller profile on the flows screen.
  const breakdown = useMemo(() => ({ ...a, demographic: undefined }), [a]);
  const hasBreakdown = Boolean(a.direction ?? a.transport);
  return (
    <div className="dsb-ref dsb-summary">
      {strip.strip.length > 0 ? <KpiStrip a={strip} iconed /> : null}
      {a.map || a.flows ? (
        <div className="dsb-summary-main">
          {a.map ? (
            <div className="dsb-ref-map">
              <MapSlot widget={a.map} hubName={hubName} summary={summary} variant="summary" />
              <p className="dsb-more">
                <Link href="/map">{t("fullMap")}</Link>
              </p>
            </div>
          ) : null}
          {a.flows ? (
            <div>
              <FlowsBlock a={a} />
              <p className="dsb-more">
                <Link href="/fmp">{t("flows")}</Link>
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="dsb-ref-pair">
        {hasBreakdown ? (
          <div>
            <ProfileBlock a={breakdown} />
            <p className="dsb-more">
              <Link href="/fmp">{t("profile")}</Link>
            </p>
          </div>
        ) : null}
        <RecentActivity headingId="dsb-activity" />
      </div>
      <nav className="ui-card dsb-details-nav" aria-labelledby="dsb-details-title">
        <h2 id="dsb-details-title">{t("title")}</h2>
        <ul>
          <li>
            <Link href="/map">{t("fullMap")}</Link>
            <span className="small">{t("fullMapText")}</span>
          </li>
          <li>
            <Link href="/fmp">{t("flows")}</Link>
            <span className="small">{t("flowsText")}</span>
          </li>
          <li>
            <Link href="/collection">{t("quality")}</Link>
            <span className="small">{t("qualityText")}</span>
          </li>
        </ul>
      </nav>
      {a.rest.length > 0 ? <DashboardGrid widgets={a.rest} /> : null}
    </div>
  );
}
