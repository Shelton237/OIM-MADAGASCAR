"use client";

import type * as GeoJSON from "geojson";
import "./map.css";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { NextIntlClientProvider, useFormatter, useLocale, useMessages, useTimeZone, useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { Banner } from "@/features/shell/ui/Tags";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { createHttpMapDataSource } from "./api/http";
import { ADMIN_LEVELS, type AdminLevel, type Classification, type MapDataSource, type GeoProvider, type Selection, type TimeStep } from "./api/types";
import SvgMapCanvas from "./components/SvgMapCanvas";
import { HubInset } from "./components/HubInset";
import { MapSkeleton } from "./components/MapSkeleton";
import { DetailPanel, type NationalSummary } from "./components/DetailPanel";
import type { AlertBadge, MapCanvasHandle, MapCanvasProps } from "./components/MapCanvas";
import { MapLegend } from "./components/MapLegend";
import { MapTable } from "./components/MapTable";
import { TimeSlider } from "./components/TimeSlider";
import { createDefaultGeoProvider } from "./geo/providers";
import { useFullscreen, useMapTheme, usePrefersReducedMotion, useRefetchOnLocaleChange } from "./hooks";
import { classIndex } from "./lib/classify";
import { canvasToBlob, composeExportCanvas, downloadBlob, exportFileName } from "./lib/export";
import { formatPercent, formatValue, provisionalShareOf } from "./lib/format";
import type { MapKeyAction } from "./lib/keynav";
import { cycleFocus } from "./lib/keynav";
import { prepareChoropleth, prepareSymbols, resolveClassification } from "./lib/prepare";
import type { TableRow } from "./lib/table";
import { buildPeriods, nextPlayIndex, periodIndexFor, periodLabel, periodTick, playbackInterval, type Speed } from "./lib/timeline";
import { MAP_MESSAGES } from "./messages";

const DynamicCanvas = dynamic(() => import("./components/MapCanvas"), {
  ssr: false,
  loading: () => <MapSkeleton />,
}) as ComponentType<MapCanvasProps>;

export interface MapPanelProps {
  /** Country label for titles (business value; defaults to Madagascar). */
  country?: string;
  /** Project whose layers are offered (the server still enforces permissions). */
  projectId?: string;
  /** Replaceable data source (tests, mocks); defaults to the analytics HTTP API. */
  dataSource?: MapDataSource;
  /** Replaceable boundary provider; defaults to the demonstration GeoJSON or PMTiles (NEXT_PUBLIC_MAP_PMTILES_URL). */
  geoProvider?: GeoProvider;
  /** Rendering component of the map itself; replaced by a stub in unit tests (no WebGL in jsdom). */
  canvas?: ComponentType<MapCanvasProps>;
  /** Content shown under the detail panel in the side column (for example the data quality card). */
  aside?: ReactNode;
  /** Set to false when the page already shows the provisional data banner. */
  showProvisionalBanner?: boolean;
  initialLayerId?: string;
  /** Reading of the map: flows of origin (default), destinations, or monitoring points alone (no choropleth). The tabs themselves belong to the dashboard page. */
  mode?: MapMode;
  /** "svg" (default) draws the flow map of the mockup; "maplibre" uses the WebGL map with vector tiles. */
  renderer?: "svg" | "maplibre";
  /** Administrative level shown at first; defaults to the regions (capture of the mockup). */
  initialLevel?: AdminLevel;
  /** Name of the hub where the monitoring points are grouped (label, inset, legend caption); defaults to the message "map.hubName". */
  hubName?: string;
  /**
   * Entries and exits for the play bar. With `indicators` (movements and entries), the map recomputes both figures from
   * their daily series for the period shown by the slider; without them, the figures describe the last day only.
   * Otherwise the sum of the circles of the displayed period is shown.
   */
  summary?: { entries: number; exits: number; indicators?: { total: string; entries: string } } | null;
}

export type MapMode = "origin" | "destination" | "points";

/** Entry point of the map feature: wraps the content with the feature's messages (namespace "map"). */
export function MapPanel(props: MapPanelProps) {
  const locale = useLocale() as "fr" | "en";
  const parent = useMessages();
  const timeZone = useTimeZone();
  const messages = useMemo(() => ({ ...parent, ...MAP_MESSAGES[locale === "en" ? "en" : "fr"] }), [parent, locale]);
  return (
    <NextIntlClientProvider locale={locale} messages={messages} timeZone={timeZone}>
      <MapPanelContent {...props} />
    </NextIntlClientProvider>
  );
}

const DEFAULT_COUNTRY = "Madagascar";

/** Sum of the daily values that fall within a period (inclusive ISO bounds); null while the series is unknown. */
function sumOver(values: readonly { date: string; value: number }[] | undefined, period: { start: string; end: string }): number | null {
  if (!values) return null;
  let sum = 0;
  for (const p of values) if (p.date >= period.start && p.date <= period.end) sum += p.value;
  return sum;
}

/** A two-letter country code (for example "MG") is shown as the country name in the interface language. */
function countryName(value: string, locale: string): string {
  if (!/^[A-Za-z]{2}$/.test(value)) return value;
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(value.toUpperCase()) ?? value;
  } catch {
    return value;
  }
}

function MapPanelContent({
  country: countryProp = DEFAULT_COUNTRY,
  projectId,
  dataSource,
  geoProvider,
  canvas,
  aside,
  showProvisionalBanner = false,
  initialLayerId,
  mode = "origin",
  renderer = "svg",
  initialLevel = "region",
  hubName,
  summary,
}: MapPanelProps) {
  const t = useTranslations("map");
  const locale = useLocale();
  const f = useFormatter();
  const country = useMemo(() => countryName(countryProp, locale), [countryProp, locale]);
  const id = useId();
  const source = useMemo(() => dataSource ?? createHttpMapDataSource({ projectId }), [dataSource, projectId]);
  const geo = useMemo(() => geoProvider ?? createDefaultGeoProvider(), [geoProvider]);
  useRefetchOnLocaleChange();

  const theme = useMapTheme();
  const reducedMotion = usePrefersReducedMotion();
  const cardRef = useRef<HTMLElement>(null);
  const handleRef = useRef<MapCanvasHandle | null>(null);
  const fullscreen = useFullscreen(cardRef);

  const [layerId, setLayerId] = useState<string | undefined>(initialLayerId);
  const [indicatorId, setIndicatorId] = useState<string | undefined>();
  const [level, setLevel] = useState<AdminLevel>(initialLevel);
  const [step, setStep] = useState<TimeStep>("day");
  const [index, setIndex] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>(1);
  const [selection, setSelection] = useState<Selection>(null);
  const [focusCode, setFocusCode] = useState<string | null>(null);
  const [validatedOnly, setValidatedOnly] = useState(false);
  const [userClassification, setUserClassification] = useState<Classification | null>(null);
  const [view, setView] = useState<"map" | "table">("map");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const [mapError, setMapError] = useState(false);

  const layersQ = useQuery({ queryKey: ["map", "layers", projectId], queryFn: ({ signal }) => source.getLayers(signal), });
  const layers = layersQ.data;
  const layer = layers?.find((l) => l.id === layerId) ?? layers?.[0];
  const indicator = layer?.indicators.find((i) => i.id === indicatorId) ?? layer?.indicators[0];

  const geoMetaQ = useQuery({ queryKey: ["map", "geo-meta"], queryFn: () => geo.getMeta(), staleTime: Infinity });
  const geoMeta = geoMetaQ.data ?? null;
  const availableLevels = useMemo(
    () => ADMIN_LEVELS.filter((l) => (geoMeta ? geoMeta.levels.includes(l) : l === "district") && (indicator?.levels ? indicator.levels.includes(l) : true)),
    [geoMeta, indicator],
  );
  const activeLevel: AdminLevel = availableLevels.includes(level) ? level : (availableLevels[0] ?? "district");

  const geoSourceQ = useQuery({ queryKey: ["map", "geo-source", activeLevel], queryFn: () => geo.getSource(activeLevel), staleTime: Infinity });
  const landQ = useQuery({ queryKey: ["map", "geo-land"], queryFn: async () => (await geo.getLand?.()) ?? null, staleTime: Infinity, retry: false });
  const unitsQ = useQuery({ queryKey: ["map", "geo-units", activeLevel], queryFn: () => geo.getUnits(activeLevel), staleTime: Infinity });
  const units = useMemo(() => unitsQ.data ?? [], [unitsQ.data]);

  const timelineQ = useQuery({
    queryKey: ["map", "timeline", projectId, indicator?.id],
    queryFn: ({ signal }) => source.getTimeline(indicator!.id, signal),
    enabled: !!indicator,
  });
  const timeline = timelineQ.data;
  // Daily series behind the play bar figures (same cache entries as the timeline of these indicators).
  const summaryIds = summary?.indicators;
  const summaryTotalQ = useQuery({
    queryKey: ["map", "timeline", projectId, summaryIds?.total],
    queryFn: ({ signal }) => source.getTimeline(summaryIds!.total, signal),
    enabled: !!summaryIds,
  });
  const summaryEntriesQ = useQuery({
    queryKey: ["map", "timeline", projectId, summaryIds?.entries],
    queryFn: ({ signal }) => source.getTimeline(summaryIds!.entries, signal),
    enabled: !!summaryIds,
  });
  const steps = timeline?.steps?.length ? timeline.steps : (["day"] as TimeStep[]);
  const activeStep = steps.includes(step) ? step : (steps[0] as TimeStep);
  const periods = useMemo(() => (timeline ? buildPeriods(timeline.start, timeline.end, activeStep) : []), [timeline, activeStep]);
  const activeIndex = periods.length === 0 ? 0 : Math.min(index ?? periods.length - 1, periods.length - 1);
  const period = periods[activeIndex];

  const params = useMemo(
    () => (indicator && period ? { indicatorId: indicator.id, day: period.start, step: activeStep, validatedOnly } : null),
    [indicator, period, activeStep, validatedOnly],
  );

  const choroQ = useQuery({
    queryKey: ["map", "choropleth", projectId, params, activeLevel],
    queryFn: ({ signal }) => source.getChoropleth({ ...params!, level: activeLevel }, signal),
    enabled: !!params,
    placeholderData: (previous) => previous,
  });
  const symbolsQ = useQuery({
    queryKey: ["map", "symbols", projectId, params],
    queryFn: ({ signal }) => source.getSymbols(params!, signal),
    enabled: !!params,
    placeholderData: (previous) => previous,
  });

  const classification = resolveClassification(userClassification, choroQ.data, indicator);
  const model = useMemo(() => prepareChoropleth(choroQ.data, units, classification), [choroQ.data, units, classification]);
  const symbols = useMemo(() => prepareSymbols(symbolsQ.data?.items ?? [], model.states), [symbolsQ.data, model.states]);

  const Canvas = canvas ?? (renderer === "svg" && geoSourceQ.data?.kind === "geojson" ? SvgMapCanvas : DynamicCanvas);
  const flows = useMemo<MapCanvasProps["flows"]>(() => {
    const values: Record<string, number> = {};
    for (const r of model.rows) if (r.value !== null && r.value > 0) values[r.code] = r.value;
    const known = new Set(units.map((u) => u.code));
    const abroadItem = (choroQ.data?.items ?? []).find((i) => !known.has(i.unitCode) && /abroad|other|autres|foreign|etranger/i.test(i.unitCode) && (i.value ?? 0) > 0);
    const scale = Math.max(0, ...(timeline?.valueByPeriod ?? []).map((p) => p.value));
    return { mode, values, abroad: abroadItem?.value ?? undefined, abroadLabel: t("abroad"), hubScale: scale > 0 ? scale : undefined };
  }, [model.rows, units, choroQ.data, timeline, mode, t]);
  const hub = hubName ?? t("hubName");
  const canvasStates = useMemo(() => (mode === "points" ? {} : model.states), [mode, model.states]);
  const clusterLabel = useCallback((count: number) => t("hubLabel", { hub, count }), [t, hub]);
  const caption = t(`legend.mode.${mode}`, { hub });

  // Playback: one timer per step, stopped at the end and under reduced motion.
  useEffect(() => {
    if (reducedMotion && playing) setPlaying(false);
  }, [reducedMotion, playing]);
  useEffect(() => {
    if (!playing || periods.length < 2) return;
    const timer = setTimeout(() => {
      const next = nextPlayIndex(activeIndex, periods.length);
      setIndex(next.index);
      if (next.done) setPlaying(false);
    }, playbackInterval(speed));
    return () => clearTimeout(timer);
  }, [playing, activeIndex, periods.length, speed]);

  const togglePlay = () => {
    if (playing) return setPlaying(false);
    if (activeIndex >= periods.length - 1) setIndex(0);
    setPlaying(true);
  };

  const changeStep = (next: TimeStep) => {
    const keepDate = period?.start;
    setStep(next);
    if (keepDate && timeline) setIndex(periodIndexFor(buildPeriods(timeline.start, timeline.end, next), keepDate));
  };

  const kind = indicator?.kind ?? "count";
  const unitName = useCallback((code: string) => units.find((u) => u.code === code)?.name ?? code, [units]);
  const shortPeriod = period ? periodTick(period, activeStep, locale) : "";
  const periodText = period ? periodLabel(period, activeStep, locale) : "";

  const provisional = useMemo(() => provisionalShareOf(choroQ.data?.stateBreakdown ?? {}), [choroQ.data]);

  const badges = useMemo<AlertBadge[]>(() => {
    const out: AlertBadge[] = [];
    for (const row of model.rows) {
      const unit = units.find((u) => u.code === row.code);
      if (row.alert > 0 && unit) {
        out.push({ id: row.code, kind: "unit", lon: unit.centroid[0], lat: unit.centroid[1], count: Math.max(1, row.alertCount), critical: row.alert === 2, label: t("alertBadge", { count: Math.max(1, row.alertCount), name: row.name }) });
      }
    }
    for (const s of symbolsQ.data?.items ?? []) {
      if ((s.alertCount ?? 0) > 0) {
        out.push({ id: s.siteId, kind: "site", lon: s.lon, lat: s.lat, count: s.alertCount ?? 1, critical: s.alertSeverity === "critical", label: t("alertBadge", { count: s.alertCount ?? 1, name: s.name }) });
      }
    }
    return out;
  }, [model.rows, units, symbolsQ.data, locale]);

  const tableRows = useMemo<TableRow[]>(() => {
    const unitRows: TableRow[] = model.rows.map((r) => ({
      kind: "unit",
      id: r.code,
      name: r.name,
      value: r.value,
      classIndex: classIndex(r.value, model.breaks),
      state: r.state,
      alert: r.alert,
      provisionalShare: r.provisionalShare,
    }));
    const siteRows: TableRow[] = (symbolsQ.data?.items ?? []).map((s) => ({
      kind: "site",
      id: s.siteId,
      name: s.name,
      value: s.value,
      classIndex: null,
      alert: s.alertCount && s.alertCount > 0 ? (s.alertSeverity === "critical" ? 2 : 1) : 0,
      provisionalShare: s.provisionalShare ?? 0,
    }));
    return [...unitRows, ...siteRows];
  }, [model, symbolsQ.data]);

  const national = useMemo<NationalSummary | null>(() => {
    if (!indicator) return null;
    const top = model.rows
      .filter((r): r is typeof r & { value: number } => r.value !== null)
      .sort((a, b) => b.value - a.value)
      .slice(0, 6)
      .map((r) => ({ code: r.code, name: r.name, value: r.value }));
    return { top, indicatorLabel: indicator.label, unit: indicator.unit, kind };
  }, [model.rows, indicator, kind]);

  const tooltipFor = useCallback(
    (target: { kind: "unit" | "site"; id: string }) => {
      if (target.kind === "unit") {
        const row = model.rows.find((r) => r.code === target.id);
        return row ? t("tooltip", { name: row.name, value: row.value === null ? t("noValue") : `${formatValue(row.value, kind, locale)} ${indicator?.unit ?? ""}` }) : null;
      }
      const site = symbolsQ.data?.items.find((s) => s.siteId === target.id);
      return site ? t("tooltip", { name: site.name, value: `${formatValue(site.value, kind, locale)} ${indicator?.unit ?? ""}` }) : null;
    },
    [model.rows, symbolsQ.data, kind, locale, indicator],
  );

  const sortedCodes = useMemo(() => [...units].sort((a, b) => a.name.localeCompare(b.name, locale, { numeric: true })).map((u) => u.code), [units, locale]);
  const [announcement, setAnnouncement] = useState("");

  const onAction = (action: MapKeyAction) => {
    if (action.type === "focusNext" || action.type === "focusPrevious") {
      const next = cycleFocus(sortedCodes, focusCode, action.type === "focusNext" ? 1 : -1);
      setFocusCode(next);
      const row = model.rows.find((r) => r.code === next);
      if (row) setAnnouncement(t("focused", { name: row.name, value: row.value === null ? t("noValue") : formatValue(row.value, kind, locale) }));
    } else if (action.type === "select" && focusCode) {
      setSelection({ kind: "unit", code: focusCode });
      setAnnouncement(t("selected", { name: unitName(focusCode) }));
    } else if (action.type === "clear") {
      setSelection(null);
      setFocusCode(null);
    } else if (action.type === "reset") {
      setSelection(null);
      setFocusCode(null);
      handleRef.current?.resetView();
    }
  };

  const resetView = () => {
    setSelection(null);
    setFocusCode(null);
    handleRef.current?.resetView();
  };

  const exportPng = async () => {
    if (!handleRef.current || !indicator || !period) return;
    setExporting(true);
    setExportError(false);
    try {
      const snapshot = await handleRef.current.capture();
      if (!snapshot) throw new Error("no canvas");
      const composed = await composeExportCanvas(snapshot, {
        title: t("title", { country }),
        subtitle: `${indicator.label} - ${periodText}`,
        unit: indicator.unit,
        legend: model.legend,
        references: symbols.references,
        noDataLabel: t("legend.noData"),
        circlesLabel: t("legend.circles", { indicator: indicator.label }),
        provisionalLabel: provisional.share > 0 ? `${t("provisional")} ${t("provisionalText", { percent: formatPercent(provisional.share, locale) })}` : null,
        boundariesLabel: geoMeta ? t("legend.boundaries", { source: geoMeta.source, vintage: geoMeta.vintage }) : "",
        generatedLabel: f.dateTime(new Date(), { dateStyle: "short", timeStyle: "short" }),
        formatNumber: (n) => f.number(n, { maximumFractionDigits: 2 }),
      });
      const blob = await canvasToBlob(composed);
      if (!blob) throw new Error("no blob");
      downloadBlob(blob, exportFileName(indicator.id, period.start));
    } catch {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  };

  // Figures of the play bar follow the period shown by the slider and are labelled with its date, never with "today".
  const lastIndex = periods.length - 1;
  const hasSummaryIds = Boolean(summaryIds);
  const hostEntries = summary?.entries;
  const hostExits = summary?.exits;
  const periodFlows = useMemo<{ entries: number; exits: number } | null>(() => {
    if (!period) return null;
    if (hasSummaryIds) {
      const total = sumOver(summaryTotalQ.data?.valueByPeriod, period);
      const entries = sumOver(summaryEntriesQ.data?.valueByPeriod, period);
      return total !== null && entries !== null ? { entries, exits: Math.max(0, total - entries) } : null;
    }
    // Host figures without their indicators describe the last day of the data only.
    if (hostEntries !== undefined && hostExits !== undefined && activeStep === "day" && activeIndex === lastIndex) return { entries: hostEntries, exits: hostExits };
    return null;
  }, [period, hasSummaryIds, summaryTotalQ.data, summaryEntriesQ.data, hostEntries, hostExits, activeStep, activeIndex, lastIndex]);
  const symbolTotal = (symbolsQ.data?.items ?? []).reduce((sum, i) => sum + i.value, 0);
  const summaryText = !period
    ? null
    : periodFlows
      ? t("timeline.summary", { date: periodText, entries: f.number(periodFlows.entries), exits: f.number(periodFlows.exits) })
      : !hasSummaryIds && indicator && (symbolsQ.data?.items.length ?? 0) > 0
        ? t("timeline.summaryTotal", { date: periodText, value: f.number(symbolTotal), unit: indicator.unit })
        : null;
  const helpId = `${id}-help`;
  const loadingMap = layersQ.isPending || geoSourceQ.isPending || unitsQ.isPending;
  const hasData = !model.noData;

  if (layersQ.isError) return <ErrorState message={t("error")} onRetry={() => void layersQ.refetch()} />;
  if (layers && layers.length === 0) return <ErrorState message={t("noLayers")} />;

  return (
    <div className="map-layout">
      <section ref={cardRef} className="ui-card map-card" aria-labelledby={`${id}-title`}>
        <header className="map-head">
          <div className="map-head-text">
            <h2 id={`${id}-title`} className="map-title">
              {t("title", { country })}
            </h2>
            <p className="map-hint">{t("hint", { unit: t(`level.pick.${activeLevel}`) })}</p>
          </div>
          <div className="map-head-actions">
            {layers && layers.length > 1 ? (
              <div role="group" aria-label={t("layerAria")} className="map-chips">
                {layers.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    className="map-chip"
                    aria-pressed={l.id === layer?.id}
                    onClick={() => {
                      setLayerId(l.id);
                      setIndicatorId(undefined);
                      setSelection(null);
                      setUserClassification(null);
                    }}
                  >
                    {l.label}
                  </button>
                ))}
              </div>
            ) : null}
            <button type="button" className="map-natbtn" onClick={resetView}>
              {t("nationalView")}
            </button>
          </div>
        </header>

        {showProvisionalBanner && provisional.share > 0 ? (
          <Banner tone="warning">
            <strong>{t("provisional")}</strong> {t("provisionalText", { percent: formatPercent(provisional.share, locale) })}
          </Banner>
        ) : null}

        {exportError ? (
          <p role="alert" className="map-error">
            {t("exportFailed")}
          </p>
        ) : null}

        {view === "map" ? (
          <div className="map-stage">
            <div className="map-frame">
            {geoSourceQ.isError || unitsQ.isError ? (
              <ErrorState message={t("geoError")} onRetry={() => { void geoSourceQ.refetch(); void unitsQ.refetch(); }} />
            ) : loadingMap || !geoSourceQ.data ? (
              <MapSkeleton />
            ) : (
              <Canvas
                theme={theme}
                source={geoSourceQ.data}
                basemapUrl={geoMeta?.basemapUrl}
                land={landQ.data}
                flows={flows}
                level={activeLevel}
                unitLabels={mode !== "points"}
                clusterLabel={clusterLabel}
                units={units}
                states={canvasStates}
                sites={symbols.collection}
                maxSiteValue={symbols.maxValue}
                selection={selection}
                focusCode={focusCode}
                badges={badges}
                tooltipFor={tooltipFor}
                onSelect={(s) => {
                  setSelection(s);
                  if (s?.kind === "unit") setFocusCode(s.code);
                }}
                onBadge={(b) => setSelection(b.kind === "unit" ? { kind: "unit", code: b.id } : { kind: "site", id: b.id })}
                onAction={onAction}
                onError={() => setMapError(true)}
                ariaLabel={t("aria", { country })}
                helpId={helpId}
                handleRef={handleRef}
              />
            )}
            <details className="map-options">
              <summary>{t("options")}</summary>
              <div className="map-toolbar" role="toolbar" aria-label={t("options")}>
                {layer && layer.indicators.length > 1 ? (
                  <div className="ui-field">
                    <label className="ui-label" htmlFor={`${id}-indicator`}>
                      {t("indicator")}
                    </label>
                    <select
                      id={`${id}-indicator`}
                      className="ui-input"
                      value={indicator?.id}
                      onChange={(e) => {
                        setIndicatorId(e.target.value);
                        setUserClassification(null);
                      }}
                    >
                      {layer.indicators.map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.label}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : null}
                <div className="ui-field">
                  <label className="ui-label" htmlFor={`${id}-level`}>
                    {t("level.label")}
                  </label>
                  <select id={`${id}-level`} className="ui-input" value={activeLevel} onChange={(e) => setLevel(e.target.value as AdminLevel)}>
                    {ADMIN_LEVELS.map((l) => (
                      <option key={l} value={l} disabled={!availableLevels.includes(l)}>
                        {t(`level.${l}`)}
                        {availableLevels.includes(l) ? "" : ` (${t("level.unavailable")})`}
                      </option>
                    ))}
                  </select>
                </div>
                <label className="map-check">
                  <input type="checkbox" checked={validatedOnly} onChange={(e) => setValidatedOnly(e.target.checked)} /> {t("validatedOnly")}
                </label>
                <button type="button" className="ui-btn" aria-pressed={false} onClick={() => setView("table")}>
                {t("showTable")}
                </button>
              </div>
            </details>
            <div className="map-controls" role="toolbar" aria-label={t("controls")}>
              <button type="button" className="map-ctl" onClick={() => handleRef.current?.zoomIn()} aria-label={t("zoomIn")} title={t("zoomIn")}>
                <span aria-hidden="true">+</span>
              </button>
              <button type="button" className="map-ctl" onClick={() => handleRef.current?.zoomOut()} aria-label={t("zoomOut")} title={t("zoomOut")}>
                <span aria-hidden="true">−</span>
              </button>
              <button
                type="button"
                className="map-ctl"
                onClick={fullscreen.toggle}
                aria-pressed={fullscreen.active}
                aria-label={fullscreen.active ? t("exitFullscreen") : t("fullscreen")}
                title={fullscreen.active ? t("exitFullscreen") : t("fullscreen")}
              >
                <span aria-hidden="true">{fullscreen.active ? "↙" : "⤢"}</span>
              </button>
              <button
                type="button"
                className="map-ctl"
                onClick={() => void exportPng()}
                disabled={exporting || loadingMap}
                aria-label={exporting ? t("exporting") : t("exportPng")}
                title={exporting ? t("exporting") : t("exportPng")}
              >
                <span aria-hidden="true">⇩</span>
              </button>
            </div>
            {!loadingMap && geoSourceQ.data ? <HubInset theme={theme} hubName={hub} periodLabel={shortPeriod} sites={symbolsQ.data?.items ?? []} scaleMax={flows?.hubScale ? flows.hubScale / 3 : undefined} /> : null}
            </div>
            {mapError ? <p className="tiny map-warning">{t("error")}</p> : null}
            <p id={helpId} className="tiny map-help">
              {t("keyboardHelp")}
            </p>
            <p className="sr-only" role="status" aria-live="polite">
              {announcement}
            </p>
          </div>
        ) : (
          <>
          <button type="button" className="ui-btn" aria-pressed onClick={() => setView("map")}>
            {t("showMap")}
          </button>
          <MapTable
            caption={t("table.caption", { indicator: indicator?.label ?? "", period: periodText })}
            rows={tableRows}
            kind={kind}
            selection={selection}
            onSelect={setSelection}
          />
          </>
        )}

        {indicator ? (
          <MapLegend
            theme={theme}
            legend={model.legend}
            unit={indicator.unit}
            indicatorLabel={indicator.label}
            references={symbols.references}
            geoMeta={geoMeta}
            hasAlerts={badges.length > 0}
            hasProvisionalDistricts={model.rows.some((r) => r.provisionalShare >= 1)}
            hasProvisionalSites={symbols.collection.features.some((ft: GeoJSON.Feature<GeoJSON.Point>) => ft.properties?.provHigh === 1)}
            noData={!hasData || mode === "points"}
            caption={caption}
            hasPriority={units.some((u) => u.priority)}
            classification={classification}
            onClassification={setUserClassification}
          />
        ) : null}

        <TimeSlider
          periods={periods}
          index={activeIndex}
          onIndex={(i) => {
            setIndex(i);
            setPlaying(false);
          }}
          step={activeStep}
          steps={steps}
          onStep={changeStep}
          playing={playing}
          onTogglePlay={togglePlay}
          speed={speed}
          onSpeed={setSpeed}
          reducedMotion={reducedMotion}
          disabled={periods.length === 0}
          summary={summaryText}
        />
      </section>

      <div className="map-side">
        {indicator && params ? (
          <DetailPanel source={source} selection={selection} params={params} level={activeLevel} country={country} national={national} onClose={() => setSelection(null)} />
        ) : (
          <div className="ui-card map-panel">
            <LoadingState rows={4} />
          </div>
        )}
        {aside}
      </div>
    </div>
  );
}
