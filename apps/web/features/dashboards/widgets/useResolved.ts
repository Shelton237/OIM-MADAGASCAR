"use client";

import { useMemo } from "react";
import { keepPreviousData, useQueries } from "@tanstack/react-query";
import { useLocale } from "next-intl";
import { queryWidget } from "../api/endpoints";
import { useIndicators, useWidgetQuery } from "../api/hooks";
import { buildSpec, isConfigured } from "../lib/filters";
import { useDashboardContext } from "../lib/context";
import { widgetTitle } from "../lib/localized";
import type { QueryResult, QuerySpec, WidgetConfig } from "../types";

export type ResolvedStatus = "loading" | "ready" | "error";

export interface Resolved {
  widget: WidgetConfig;
  spec: QuerySpec;
  title: string;
  result: QueryResult | undefined;
  status: ResolvedStatus;
  refetch: () => void;
}

/** Effective query of a widget (dashboard filters overridden by its own, R-DB-4) and its result, for composite blocks. */
export function useResolved(widget: WidgetConfig | undefined, patch?: Partial<WidgetConfig>): Resolved | null {
  const ctx = useDashboardContext();
  const locale = useLocale();
  const indicators = useIndicators(ctx.projectId);
  const effective = useMemo(() => (widget ? { ...widget, ...patch } : undefined), [widget, patch]);
  const spec = useMemo(
    () => buildSpec(ctx.projectId, effective ?? { filters: {} }, ctx.filters, ctx.now, ctx.scope),
    [ctx.projectId, effective, ctx.filters, ctx.now, ctx.scope],
  );
  const enabled = Boolean(effective) && isConfigured(effective as WidgetConfig);
  const query = useWidgetQuery(spec, enabled);
  if (!widget || !effective) return null;
  const indicator = indicators.data?.find((i) => i.id === widget.indicatorId || i.code === widget.indicatorId);
  const title = widgetTitle(widget.title, indicator, locale);
  const status: ResolvedStatus = query.data ? "ready" : query.isError ? "error" : "loading";
  return { widget: effective, spec, title, result: query.data, status, refetch: () => void query.refetch() };
}

/** Results of several widgets at once (same cache entries as `useResolved`), for the footer of a block. */
export function useResolvedMany(widgets: readonly WidgetConfig[]): (QueryResult | undefined)[] {
  const ctx = useDashboardContext();
  const specs = useMemo(() => widgets.map((w) => buildSpec(ctx.projectId, w, ctx.filters, ctx.now, ctx.scope)), [widgets, ctx.projectId, ctx.filters, ctx.now, ctx.scope]);
  const queries = useQueries({
    queries: specs.map((spec, i) => ({
      queryKey: ["dash", "query", spec],
      queryFn: ({ signal }: { signal: AbortSignal }) => queryWidget(spec, signal),
      enabled: isConfigured(widgets[i] as WidgetConfig),
      placeholderData: keepPreviousData,
    })),
  });
  return queries.map((q) => q.data);
}
