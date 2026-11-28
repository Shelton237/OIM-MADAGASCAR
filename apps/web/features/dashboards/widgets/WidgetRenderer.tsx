"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useIndicators, useWidgetQuery } from "../api/hooks";
import { buildSpec, isConfigured, overriddenKeys } from "../lib/filters";
import { useDashboardContext, type MapSummary } from "../lib/context";
import { widgetTitle } from "../lib/localized";
import { DATA_WIDGET_TYPES, type QueryResult, type WidgetConfig } from "../types";
import { WidgetFrame, type FrameStatus } from "../ui/WidgetFrame";
import { ChartBody, GaugeBody, KeyFigureBody, TableBody, TextBody } from "./bodies";

/** True when a result carries nothing to draw (no records on the period). */
export function isEmptyResult(type: WidgetConfig["type"], r: QueryResult): boolean {
  if (r.suppressed) return false;
  if (type === "keyFigure" || type === "gauge") return r.value === null || r.value === undefined;
  if (type === "table") return !r.rows || r.rows.length === 0;
  return !r.series || r.series.every((s) => s.points.every((p) => p.y === null && !p.suppressed));
}

export function MapSlot({ widget, hubName, summary, aside, variant }: { widget: WidgetConfig; hubName?: string; summary?: MapSummary | null; aside?: ReactNode; variant?: "full" | "summary" }) {
  const { renderMap, projectId, filters, map, scope } = useDashboardContext();
  const t = useTranslations("dsb.widget");
  const rendered = renderMap?.({
    widget,
    projectId,
    filters,
    scope,
    mode: map.mode,
    onModeChange: map.onModeChange,
    hubName: hubName ?? map.hubName,
    summary: summary !== undefined ? summary : map.summary,
    aside,
    variant,
  });
  return (
    <div className="dsb-mapslot">
      {rendered ?? (
        <>
          <p className="small">{t("mapPending")}</p>
          {aside}
        </>
      )}
    </div>
  );
}

export interface WidgetRendererProps {
  widget: WidgetConfig;
  /** Builder controls rendered in the frame header. */
  actions?: ReactNode;
  headingLevel?: 2 | 3;
}

/** Resolves one widget: effective filters, data query, state, and the matching body inside a WidgetFrame. */
export function WidgetRenderer({ widget, actions, headingLevel }: WidgetRendererProps) {
  const t = useTranslations("dsb");
  const tf = useTranslations("dsb.filters");
  const locale = useLocale();
  const ctx = useDashboardContext();
  const [showTable, setShowTable] = useState(false);

  const isData = DATA_WIDGET_TYPES.includes(widget.type);
  const configured = isConfigured(widget);
  const spec = useMemo(
    () => buildSpec(ctx.projectId, widget, ctx.filters, ctx.now, ctx.scope),
    [ctx.projectId, widget, ctx.filters, ctx.now, ctx.scope],
  );
  const query = useWidgetQuery(spec, isData && configured);
  const indicators = useIndicators(ctx.projectId);
  const indicator = indicators.data?.find((i) => i.id === widget.indicatorId);
  const title = widgetTitle(widget.title, indicator, locale, t(`widget.type.${widget.type}`));

  const result = query.data;
  const empty = result ? isEmptyResult(widget.type, result) : false;

  const reportState = ctx.reportState;
  const share = result && !empty ? result.provisionalShare : null;
  useEffect(() => {
    reportState(widget.id, share);
    return () => reportState(widget.id, null);
  }, [reportState, widget.id, share]);

  const local = overriddenKeys(widget.filters).map((k) => tf(`key.${k}`));
  const isChart = widget.type === "timeSeries" || widget.type === "bar" || widget.type === "stackedBar" || widget.type === "donut";

  let status: FrameStatus = "ready";
  if (isData) {
    if (!configured) status = "empty";
    else if (query.isPending) status = "loading";
    else if (query.isError && !result) status = "error";
    else if (empty) status = "empty";
  }

  let body: ReactNode = null;
  if (widget.type === "text") body = <TextBody text={widget.options.text ?? ""} />;
  else if (widget.type === "map") body = <MapSlot widget={widget} />;
  else if (result) {
    if (widget.type === "keyFigure") body = <KeyFigureBody widget={widget} result={result} label={title} />;
    else if (widget.type === "gauge") body = <GaugeBody widget={widget} result={result} label={title} />;
    else if (widget.type === "table") body = <TableBody result={result} caption={title} />;
    else if (isChart)
      body = (
        <ChartBody kind={widget.type as "timeSeries" | "bar" | "stackedBar" | "donut"} horizontal={widget.options.horizontal} result={result} showTable={showTable} caption={title} />
      );
  }

  const hasQuery = isData && configured;
  return (
    <WidgetFrame
      id={widget.id}
      title={title}
      status={status}
      asOf={hasQuery ? result?.asOf : null}
      provisionalShare={hasQuery ? result?.provisionalShare : null}
      spec={hasQuery ? spec : null}
      localFilters={local}
      onRetry={() => void query.refetch()}
      errorMessage={t("widget.error")}
      emptyMessage={!configured ? t("widget.notConfigured") : t("widget.empty")}
      tableToggle={isChart && status === "ready" ? { showTable, onToggle: () => setShowTable((v) => !v) } : undefined}
      actions={actions}
      headingLevel={headingLevel}
    >
      {body}
    </WidgetFrame>
  );
}
