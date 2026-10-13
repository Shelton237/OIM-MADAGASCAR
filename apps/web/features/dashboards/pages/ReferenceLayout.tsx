"use client";

import { useMemo } from "react";
import { DashboardGrid } from "../builder/DashboardGrid";
import { arrange, isReferenceLayout, type Arrangement } from "../lib/arrange";
import type { MapSummary } from "../lib/context";
import type { Indicator, WidgetConfig } from "../types";
import { MapSlot } from "../widgets/WidgetRenderer";
import { FlowsBlock, KpiStrip, NationalPanel, ProfileBlock, QualityBlock } from "../widgets/blocks";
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
 * Reference layout of the default dashboard (docs/design/mockups/dashboard.png): key figures on one line, the map with
 * the national panel and the data quality block beside it, then flows and traveller profile. Widgets that play no role
 * in this layout keep the ordinary 12-column grid underneath.
 */
export function ReferenceLayout({ a, hubName }: { a: Arrangement; hubName?: string }) {
  const summary = useDaySummary(a);
  const hasSide = Boolean(a.day ?? a.origin) || a.quality.length > 0;
  const hasProfile = Boolean(a.direction ?? a.demographic ?? a.transport);
  // The map owns the side column next to it; the national panel and the data quality block are handed to it.
  const side = hasSide ? (
    <>
      {a.day ?? a.origin ? <NationalPanel a={a} /> : null}
      {a.quality.length > 0 ? <QualityBlock a={a} /> : null}
    </>
  ) : null;
  return (
    <div className="dsb-ref">
      {a.strip.length > 0 ? <KpiStrip a={a} /> : null}
      {a.map ? (
        <div className="dsb-ref-map">
          <MapSlot widget={a.map} hubName={hubName} summary={summary} aside={side} />
        </div>
      ) : hasSide ? (
        <div className="dsb-ref-pair">{side}</div>
      ) : null}
      {a.flows || hasProfile ? (
        <div className="dsb-ref-pair">
          {a.flows ? <FlowsBlock a={a} /> : null}
          {hasProfile ? <ProfileBlock a={a} /> : null}
        </div>
      ) : null}
      {a.rest.length > 0 ? <DashboardGrid widgets={a.rest} /> : null}
    </div>
  );
}
