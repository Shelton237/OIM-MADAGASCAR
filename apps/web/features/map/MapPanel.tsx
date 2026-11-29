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
import {
  ADMIN_LEVELS,
  type AdminLevel,
  type Classification,
  type FlowDirection,
  type FlowsResponse,
  type GeoProvider,
  type IndicatorDef,
  type MapDataSource,
  type Selection,
  type TimeStep,
} from "./api/types";
import SvgMapCanvas from "./components/SvgMapCanvas";
import { HubInset, hubGroup } from "./components/HubInset";
import { MapSkeleton } from "./components/MapSkeleton";
import { DetailPanel, type NationalSummary } from "./components/DetailPanel";
import type { AlertBadge, FlowLayer, MapCanvasHandle, MapCanvasProps } from "./components/MapCanvas";
import { MapLegend } from "./components/MapLegend";
import { MapTable } from "./components/MapTable";
import type { MapCard } from "./components/MapTooltip";
import { TimeSlider, type SliderHistogram } from "./components/TimeSlider";
import { createDefaultGeoProvider } from "./geo/providers";
import { territoryBbox } from "./lib/geo";
import { useAnimatedNumber, useFullscreen, useMapTheme, usePrefersReducedMotion, useRefetchOnLocaleChange } from "./hooks";
import { classIndex } from "./lib/classify";
import { canvasToBlob, composeExportCanvas, downloadBlob, exportFileName } from "./lib/export";
import { flowSamples, shapeOf, type SymbolShape } from "./lib/flowmap";
import { flowData, formatChange, siteTotals, unitFlowSummary, type AbroadAnchor } from "./lib/flows";
import { formatPercent, formatValue, provisionalShareOf } from "./lib/format";
import type { MapKeyAction } from "./lib/keynav";
import { cycleFocus } from "./lib/keynav";
import { prepareChoropleth, prepareSymbols, resolveClassification, type UnitState } from "./lib/prepare";
import type { FlowTableRow, TableRow } from "./lib/table";
import { buildPeriods, nextPlayIndex, periodIndexFor, periodLabel, periodTick, periodsWithDates, playbackInterval, sumByPeriod, type Speed } from "./lib/timeline";
import { MAP_MESSAGES } from "./messages";

const DynamicCanvas = dynamic(() => import("./components/MapCanvas"), {
  ssr: false,
  loading: () => <MapSkeleton />,
}) as ComponentType<MapCanvasProps>;

/**
 * Reading of the map, chosen with the layer switcher on the map: flows of origin towards the monitoring points (default),
 * destinations from them, both directions together, active alerts, or the monitoring points alone (no fill).
 */
export type MapMode = "origin" | "destination" | "both" | "alerts" | "points";
export const MAP_MODES: readonly MapMode[] = ["origin", "destination", "both", "alerts", "points"];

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
  /** "summary": overview for a dashboard, in one column; the detail of a selected point or zone opens under the map. */
  variant?: "full" | "summary";
  /** "territory": opens on the units that hold the monitoring points of the project; "country" (default): whole country. */
  fit?: "country" | "territory";
  initialLayerId?: string;
  /** Dates of the round in focus (inclusive ISO days): the time slider never leaves them. Absent: whole timeline. */
  window?: { from: string; to: string } | null;
  /** Layer shown first (and kept in sync when the host changes it, for example from the URL). */
  mode?: MapMode;
  /** Called when the user picks another layer on the map (the host may keep it in the URL). */
  onModeChange?: (mode: MapMode) => void;
  /** "svg" (default) draws the flow map of the mockup; "maplibre" uses the WebGL map with vector tiles. */
  renderer?: "svg" | "maplibre";
  /** Administrative level shown at first; defaults to the districts (R-MP-1), or the first level that has boundaries. */
  initialLevel?: AdminLevel;
  /** Name of the hub where the monitoring points are grouped (label, inset, legend caption); defaults to the message "map.hubName". */
  hubName?: string;
  /**
   * Entries and exits for the play bar. With `indicators` (movements and entries), the map recomputes both figures from
   * their daily series for the period shown by the slider; without them, the figures describe the last day only.
   * Otherwise the flows of the period (GET /map/flows), or the sum of the symbols of the displayed period, are shown.
   */
  summary?: { entries: number; exits: number; indicators?: { total: string; entries: string } } | null;
}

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

/** Timeline restricted to the round in focus. A round with no day in common keeps its own dates (nothing to play). */
export function clampTimeline<T extends { start: string; end: string }>(timeline: T | undefined, window: { from: string; to: string } | null | undefined): T | undefined {
  if (!timeline || !window) return timeline;
  const start = timeline.start > window.from ? timeline.start : window.from;
  const end = timeline.end < window.to ? timeline.end : window.to;
  return start <= end ? { ...timeline, start, end } : { ...timeline, start: window.from, end: window.to };
}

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

const DIRECTIONS_OF: Record<MapMode, FlowDirection[]> = { origin: ["in"], destination: ["out"], both: ["in", "out"], alerts: [], points: [] };

function MapPanelContent({
  country: countryProp = DEFAULT_COUNTRY,
  projectId,
  dataSource,
  geoProvider,
  canvas,
  aside,
  showProvisionalBanner = false,
  variant = "full",
  fit = "country",
  initialLayerId,
  window: timeWindow,
  mode: modeProp = "origin",
  onModeChange,
  renderer = "svg",
  initialLevel = "district",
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

  const [mode, setMode] = useState<MapMode>(modeProp);
  useEffect(() => setMode(modeProp), [modeProp]);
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
  const [transportChoice, setTransportChoice] = useState<{ projectId: string | undefined; mode: string; directions: Record<FlowDirection, boolean> }>({ projectId, mode: "", directions: { in: false, out: false } });
  const [particles, setParticles] = useState(true);
  const [userClassification, setUserClassification] = useState<Classification | null>(null);
  const [view, setView] = useState<"map" | "table">("map");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const [mapError, setMapError] = useState(false);

  const changeMode = (next: MapMode) => {
    setMode(next);
    setIndicatorId(undefined);
    setUserClassification(null);
    onModeChange?.(next);
  };

  const layersQ = useQuery({ queryKey: ["map", "layers", projectId], queryFn: ({ signal }) => source.getLayers(signal) });
  const layers = layersQ.data;
  const layer = layers?.find((l) => l.id === layerId) ?? layers?.[0];
  const allIndicators = useMemo(() => (layers ?? []).flatMap((l) => l.indicators), [layers]);
  const flowIndicator = (direction: FlowDirection): IndicatorDef | undefined => allIndicators.find((i) => i.flow === direction);
  const inIndicator = flowIndicator("in");
  const outIndicator = flowIndicator("out");
  // Origins show the entries indicator, destinations the exits indicator (from the project configuration), unless the user picks one.
  const modeIndicatorId = mode === "destination" ? outIndicator?.id : inIndicator?.id;
  const indicator =
    layer?.indicators.find((i) => i.id === indicatorId) ?? layer?.indicators.find((i) => i.id === modeIndicatorId) ?? layer?.indicators[0];

  const geoMetaQ = useQuery({ queryKey: ["map", "geo-meta"], queryFn: () => geo.getMeta(), staleTime: Infinity });
  const geoMeta = geoMetaQ.data ?? null;
  const availableLevels = useMemo(
    () => ADMIN_LEVELS.filter((l) => (geoMeta ? geoMeta.levels.includes(l) : l === "district") && (indicator?.levels ? indicator.levels.includes(l) : true)),
    [geoMeta, indicator],
  );
  const activeLevel: AdminLevel = availableLevels.includes(level) ? level : (availableLevels[0] ?? "district");

  const geoSourceQ = useQuery({ queryKey: ["map", "geo-source", activeLevel], queryFn: () => geo.getSource(activeLevel), staleTime: Infinity });
  const landQ = useQuery({ queryKey: ["map", "geo-land"], queryFn: async () => (await geo.getLand?.()) ?? null, staleTime: Infinity, retry: false });
  const contextQ = useQuery({ queryKey: ["map", "geo-context"], queryFn: async () => (await geo.getContext?.()) ?? null, staleTime: Infinity, retry: false });
  const unitsQ = useQuery({ queryKey: ["map", "geo-units", activeLevel], queryFn: () => geo.getUnits(activeLevel), staleTime: Infinity });
  const units = useMemo(() => unitsQ.data ?? [], [unitsQ.data]);

  const timelineQ = useQuery({
    queryKey: ["map", "timeline", projectId, indicator?.id],
    queryFn: ({ signal }) => source.getTimeline(indicator!.id, signal),
    enabled: !!indicator,
  });
  // By its two dates, not by the object: a caller may build the window at each render.
  const windowFrom = timeWindow?.from;
  const windowTo = timeWindow?.to;
  const timeline = useMemo(
    () => clampTimeline(timelineQ.data, windowFrom && windowTo ? { from: windowFrom, to: windowTo } : null),
    [timelineQ.data, windowFrom, windowTo],
  );
  // Daily series behind the play bar figures and the histogram of the slider (same cache entries as the timeline of these indicators).
  const summaryIds = summary?.indicators;
  const seriesQuery = (indicatorRef: string | undefined) => ({
    queryKey: ["map", "timeline", projectId, indicatorRef],
    queryFn: ({ signal }: { signal: AbortSignal }) => source.getTimeline(indicatorRef as string, signal),
    enabled: !!indicatorRef,
  });
  const summaryTotalQ = useQuery(seriesQuery(summaryIds?.total));
  const summaryEntriesQ = useQuery(seriesQuery(summaryIds?.entries));
  const entriesSeriesQ = useQuery(seriesQuery(inIndicator?.id));
  const exitsSeriesQ = useQuery(seriesQuery(outIndicator?.id));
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
  // Flows of the monitoring point in focus, or of all the points when none is ("" = all): choosing a point, on the
  // map or in the site filter, gives the view of that point (its detail and its own flows).
  const flowSite = selection?.kind === "site" ? selection.id : "";
  // Transport mode of the flows ("" = every mode). The choice belongs to one project: another project starts unfiltered.
  const flowTransport = transportChoice.projectId === projectId ? transportChoice.mode : "";
  // The server tells, for entries and for exits apart, whether their records carry the mode: a direction that does
  // not is never asked with the filter (it would be refused) and is said to be unfiltered.
  const transportFor = transportChoice.projectId === projectId ? transportChoice.directions : { in: false, out: false };
  const flowQuery = (direction: FlowDirection) => ({
    queryKey: ["map", "flows", projectId, direction, activeLevel, period?.start, activeStep, validatedOnly, flowSite, transportFor[direction] ? flowTransport : ""],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      source.getFlows!(
        { day: period!.start, step: activeStep, validatedOnly, level: activeLevel, direction, ...(flowSite ? { siteId: flowSite } : {}), ...(flowTransport && transportFor[direction] ? { transport: flowTransport } : {}) },
        signal,
      ),
    enabled: !!period && typeof source.getFlows === "function",
    placeholderData: (previous: FlowsResponse | undefined) => previous,
  });
  const flowsInQ = useQuery(flowQuery("in"));
  const flowsOutQ = useQuery(flowQuery("out"));
  const flowsIn = flowsInQ.data ?? null;
  const flowsOut = flowsOutQ.data ?? null;
  // What the server says about the transport filter, for each direction: offered when at least one carries the mode.
  const transportIn = flowsIn?.transport ?? null;
  const transportOut = flowsOut?.transport ?? null;
  const transportInfo =
    transportIn || transportOut
      ? {
          configured: Boolean(transportIn?.configured || transportOut?.configured),
          available: Boolean(transportIn?.available || transportOut?.available),
          modes: [...new Map([...(transportIn?.modes ?? []), ...(transportOut?.modes ?? [])].map((m) => [m.key, m])).values()],
          only: transportIn?.available && transportOut && !transportOut.available ? ("in" as const) : transportOut?.available && transportIn && !transportIn.available ? ("out" as const) : null,
        }
      : null;

  const kind = indicator?.kind ?? "count";
  const classification = resolveClassification(userClassification, choroQ.data, indicator);
  const model = useMemo(() => prepareChoropleth(choroQ.data, units, classification, kind), [choroQ.data, units, classification, kind]);
  const symbols = useMemo(() => prepareSymbols(symbolsQ.data?.items ?? [], model.states), [symbolsQ.data, model.states]);

  const Canvas = canvas ?? (renderer === "svg" && geoSourceQ.data?.kind === "geojson" ? SvgMapCanvas : DynamicCanvas);
  const hub = hubName ?? t("hubName");
  const directions = DIRECTIONS_OF[mode];
  const unitName = useCallback((code: string) => units.find((u) => u.code === code)?.name ?? code, [units]);
  const siteName = useCallback((siteId: string) => symbolsQ.data?.items.find((s) => s.siteId === siteId)?.name ?? hub, [symbolsQ.data, hub]);
  const previousLabel = t(`vsPrevious.${activeStep}`);

  const changeText = useCallback(
    (current: number | null, previous: number | null) => {
      const c = formatChange(current, previous, locale);
      if (c === null) return null;
      return c === "fresh" ? t("fresh") : `${c.text} ${previousLabel}`;
    },
    [locale, previousLabel, t],
  );

  const flowLayer = useMemo<FlowLayer | null>(() => {
    if (directions.length === 0) return null;
    const responses = [directions.includes("in") ? flowsIn : null, directions.includes("out") ? flowsOut : null].filter((r): r is FlowsResponse => r !== null);
    if (responses.length === 0) return null;
    const abroad = new Map<string, AbroadAnchor>();
    for (const r of responses) for (const a of r.abroad) abroad.set(a.key, { key: a.key, label: a.label, anchor: a.anchor });
    const totals = { in: flowsIn?.total ?? null, out: flowsOut?.total ?? null };
    return {
      data: responses.flatMap((r) => flowData(r)),
      scaleMax: Math.max(0, ...responses.map((r) => r.scaleMax)),
      abroad: [...abroad.values()],
      particles: particles && !reducedMotion,
      describe: ({ direction, fromName, toName, value, previous }) => {
        const total = totals[direction];
        const head = t("flowTip", { from: fromName, to: toName, value: f.number(value), share: total ? formatPercent(value / total, locale) : "-" });
        const change = changeText(value, previous);
        return change ? `${head} · ${change}` : head;
      },
    };
  }, [directions, flowsIn, flowsOut, particles, reducedMotion, t, f, locale, changeText]);

  const canvasStates = useMemo<Record<string, UnitState>>(() => {
    if (mode === "points") return {};
    if (mode === "alerts") {
      const out: Record<string, UnitState> = {};
      for (const [code, s] of Object.entries(model.states)) out[code] = { slot: 0, nodata: 0, alert: s.alert, provisional: 0 };
      return out;
    }
    return model.states;
  }, [mode, model.states]);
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
  }, [model.rows, units, symbolsQ.data, t]);

  const inBySite = useMemo(() => siteTotals(flowsIn), [flowsIn]);
  const outBySite = useMemo(() => siteTotals(flowsOut), [flowsOut]);
  const flowsKnown = flowsIn !== null || flowsOut !== null;

  const tableRows = useMemo<TableRow[]>(() => {
    const unitRows: TableRow[] = model.rows.map((r) => {
      const s = flowsKnown ? unitFlowSummary(r.code, flowsIn, flowsOut) : null;
      return {
        kind: "unit",
        id: r.code,
        name: r.name,
        value: r.value,
        classIndex: classIndex(r.value, model.breaks),
        state: r.state,
        alert: r.alert,
        provisionalShare: r.provisionalShare,
        ...(s ? { entries: s.partial && s.entries === null ? null : s.entries, exits: s.partial && s.exits === null ? null : s.exits } : {}),
      };
    });
    const siteRows: TableRow[] = (symbolsQ.data?.items ?? []).map((s) => ({
      kind: "site",
      id: s.siteId,
      name: s.name,
      value: s.value,
      classIndex: null,
      alert: s.alertCount && s.alertCount > 0 ? (s.alertSeverity === "critical" ? 2 : 1) : 0,
      provisionalShare: s.provisionalShare ?? 0,
      ...(flowsKnown ? { entries: inBySite.get(s.siteId) ?? 0, exits: outBySite.get(s.siteId) ?? 0 } : {}),
    }));
    return [...unitRows, ...siteRows];
  }, [model, symbolsQ.data, flowsKnown, flowsIn, flowsOut, inBySite, outBySite]);

  const flowRows = useMemo<FlowTableRow[] | undefined>(() => {
    if (!flowsKnown) return undefined;
    const rows: FlowTableRow[] = [];
    for (const r of [flowsIn, flowsOut]) {
      if (!r) continue;
      const inbound = r.direction === "in";
      for (const i of r.items) {
        const code = (inbound ? i.originCode : i.destCode) as string;
        const place = units.some((u) => u.code === code) ? unitName(code) : i.name;
        const site = siteName(i.siteId);
        rows.push({ id: `${r.direction}:${code}:${i.siteId}`, direction: r.direction, origin: inbound ? place : site, destination: inbound ? site : place, value: i.value, previous: i.previousValue, unitCode: units.some((u) => u.code === code) ? code : null });
      }
      for (const a of r.abroad) rows.push({ id: `${r.direction}:abroad:${a.key}`, direction: r.direction, origin: inbound ? a.label : hub, destination: inbound ? hub : a.label, value: a.value, previous: a.previousValue, unitCode: null });
    }
    return rows;
  }, [flowsKnown, flowsIn, flowsOut, units, unitName, siteName, hub]);

  const national = useMemo<NationalSummary | null>(() => {
    if (!indicator) return null;
    const top = model.rows
      .filter((r): r is typeof r & { value: number } => r.value !== null)
      .sort((a, b) => b.value - a.value)
      .slice(0, 6)
      .map((r) => ({ code: r.code, name: r.name, value: r.value }));
    return { top, indicatorLabel: indicator.label, unit: indicator.unit, kind };
  }, [model.rows, indicator, kind]);

  const minCount = flowsIn?.minCount ?? flowsOut?.minCount;
  const countText = useCallback((v: number | null) => (v === null ? `< ${minCount ?? 5}` : f.number(v)), [f, minCount]);

  const tooltipFor = useCallback(
    (target: { kind: "unit" | "site"; id: string }): MapCard | null => {
      const unitLabel = indicator?.unit ?? "";
      if (target.kind === "unit") {
        const row = model.rows.find((r) => r.code === target.id);
        if (!row) return null;
        const rows: MapCard["rows"] = [];
        rows.push({ label: indicator?.label ?? "", value: row.value === null ? t("noValue") : `${formatValue(row.value, kind, locale)} ${unitLabel}`.trim(), note: changeText(row.value, row.previousValue) ?? undefined });
        if (flowsKnown) {
          const s = unitFlowSummary(row.code, flowsIn, flowsOut);
          const line = (value: number | null, share: number | null, previous: number | null) =>
            ({ value: share !== null && value !== null ? t("card.withShare", { value: countText(value), share: formatPercent(share, locale) }) : countText(value), note: changeText(value, previous) ?? undefined });
          if (flowsIn) rows.push({ label: t("card.entries", { hub }), ...line(s.entries, s.entriesShare, s.previousEntries) });
          if (flowsOut) rows.push({ label: t("card.exits", { hub }), ...line(s.exits, s.exitsShare, s.previousExits) });
        }
        if (row.alert > 0) rows.push({ label: t("card.alerts"), value: `! ${row.alertCount}` });
        return { title: row.name, subtitle: periodText, rows };
      }
      const site = symbolsQ.data?.items.find((s) => s.siteId === target.id);
      if (!site) return null;
      const rows: MapCard["rows"] = [{ label: indicator?.label ?? "", value: `${formatValue(site.value, kind, locale)} ${unitLabel}`.trim() }];
      if (flowsIn) rows.push({ label: t("card.siteEntries"), value: countText(inBySite.get(site.siteId) ?? 0) });
      if (flowsOut) rows.push({ label: t("card.siteExits"), value: countText(outBySite.get(site.siteId) ?? 0) });
      if ((site.alertCount ?? 0) > 0) rows.push({ label: t("card.alerts"), value: `! ${site.alertCount}` });
      return { title: site.name, subtitle: periodText, rows };
    },
    [model.rows, symbolsQ.data, kind, locale, indicator, t, flowsKnown, flowsIn, flowsOut, inBySite, outBySite, hub, periodText, changeText, countText],
  );
  const clusterCard = useCallback(
    (siteIds: string[]): MapCard | null => {
      const items = (symbolsQ.data?.items ?? []).filter((s) => siteIds.includes(s.siteId));
      if (!items.length) return null;
      return {
        title: t("hubLabel", { hub, count: items.length }),
        subtitle: periodText,
        rows: [...items].sort((a, b) => b.value - a.value).map((s) => ({ label: s.name, value: `${formatValue(s.value, kind, locale)} ${indicator?.unit ?? ""}`.trim() })),
      };
    },
    [symbolsQ.data, t, hub, periodText, kind, locale, indicator],
  );
  const siteLabel = useCallback(
    ({ name, count, alert }: { name: string; count: number; alert: number }) => {
      const base = count > 1 ? t("hubZoom", { hub: name }) : t("siteOpen", { name });
      return alert > 0 ? `${base} - ${t("legend.alert")}` : base;
    },
    [t],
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

  // Opens on the territory of the project, once per project and level; "national view" and the zoom stay free afterwards.
  const territory = useMemo(() => (fit === "territory" ? territoryBbox(units, symbolsQ.data?.items ?? []) : null), [fit, units, symbolsQ.data]);
  const fittedKey = useRef<string | null>(null);
  useEffect(() => {
    const key = `${projectId ?? ""}:${activeLevel}`;
    if (!territory || fittedKey.current === key) return;
    let tries = 0;
    let frame = 0;
    const apply = () => {
      if (handleRef.current) {
        handleRef.current.zoomToBounds(territory, true);
        fittedKey.current = key;
      } else if (tries++ < 60) frame = requestAnimationFrame(apply);
    };
    apply();
    return () => cancelAnimationFrame(frame);
  }, [territory, projectId, activeLevel]);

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
    if (flowsIn?.total !== undefined && flowsIn?.total !== null && flowsOut?.total !== undefined && flowsOut?.total !== null) return { entries: flowsIn.total, exits: flowsOut.total };
    return null;
  }, [period, hasSummaryIds, summaryTotalQ.data, summaryEntriesQ.data, hostEntries, hostExits, activeStep, activeIndex, lastIndex, flowsIn, flowsOut]);
  const shownEntries = useAnimatedNumber(periodFlows?.entries ?? null, reducedMotion);
  const shownExits = useAnimatedNumber(periodFlows?.exits ?? null, reducedMotion);
  const symbolTotal = (symbolsQ.data?.items ?? []).reduce((sum, i) => sum + i.value, 0);
  const summaryText = !period
    ? null
    : periodFlows && shownEntries !== null && shownExits !== null
      ? t("timeline.summary", { date: periodText, entries: f.number(Math.round(shownEntries)), exits: f.number(Math.round(shownExits)) })
      : !hasSummaryIds && indicator && (symbolsQ.data?.items.length ?? 0) > 0
        ? t("timeline.summaryTotal", { date: periodText, value: f.number(symbolTotal), unit: indicator.unit })
        : null;

  // Histogram of the slider: daily entries and exits of the configured flow indicators (or of the host figures), alert markers.
  const histogram = useMemo<SliderHistogram | null>(() => {
    const entriesDaily = entriesSeriesQ.data?.valueByPeriod ?? summaryEntriesQ.data?.valueByPeriod;
    let exitsDaily = exitsSeriesQ.data?.valueByPeriod;
    if (!exitsDaily && summaryTotalQ.data?.valueByPeriod && summaryEntriesQ.data?.valueByPeriod) {
      const entriesByDay = new Map(summaryEntriesQ.data.valueByPeriod.map((p) => [p.date, p.value]));
      exitsDaily = summaryTotalQ.data.valueByPeriod.map((p) => ({ date: p.date, value: Math.max(0, p.value - (entriesByDay.get(p.date) ?? 0)) }));
    }
    if (!entriesDaily && !exitsDaily) return null;
    const alertDates = [...(entriesSeriesQ.data?.alerts ?? []), ...(exitsSeriesQ.data?.alerts ?? []), ...(timeline?.alerts ?? [])].map((a) => a.date);
    return { entries: sumByPeriod(entriesDaily, periods), exits: sumByPeriod(exitsDaily, periods), alerts: periodsWithDates(alertDates, periods) };
  }, [entriesSeriesQ.data, exitsSeriesQ.data, summaryEntriesQ.data, summaryTotalQ.data, timeline, periods]);

  const shapes = useMemo<SymbolShape[]>(() => [...new Set((symbolsQ.data?.items ?? []).map((s) => shapeOf(s.symbol)))].sort(), [symbolsQ.data]);
  const insetSites = symbolsQ.data?.items ?? [];
  const showInset = !loadingFor(geoSourceQ.isPending, unitsQ.isPending) && geoSourceQ.data && hubGroup(insetSites) !== null;

  const helpId = `${id}-help`;
  const loadingMap = layersQ.isPending || geoSourceQ.isPending || unitsQ.isPending;
  const hasData = !model.noData;
  const fillLegend = mode !== "points" && mode !== "alerts";

  if (layersQ.isError) return <ErrorState message={t("error")} onRetry={() => void layersQ.refetch()} />;
  if (layers && layers.length === 0) return <ErrorState message={t("noLayers")} />;

  return (
    <div className="map-layout" data-variant={variant}>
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
          </div>
        </header>

        <div className="map-toolbar" role="toolbar" aria-label={t("options")}>
          {/* Left: what the map shows (filters). Right: how it is shown (view). One row, one button style. */}
          <div className="map-toolgroup" role="group" aria-label={t("groups.filters")}>
          {layer && layer.indicators.length > 1 ? (
            <div className="ui-field map-field">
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
          <div className="ui-field map-field">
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
          {typeof source.getFlows === "function" && (symbolsQ.data?.items.length ?? 0) > 1 ? (
            <div className="ui-field map-field">
              <label className="ui-label" htmlFor={`${id}-site`}>
                {t("siteFilter.label")}
              </label>
              <select
                id={`${id}-site`}
                className="ui-input"
                value={flowSite}
                onChange={(e) => setSelection(e.target.value ? { kind: "site", id: e.target.value } : null)}
              >
                <option value="">{t("siteFilter.all")}</option>
                {(symbolsQ.data?.items ?? []).map((s) => (
                  <option key={s.siteId} value={s.siteId}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          {transportInfo?.configured ? (
            <div className="ui-field map-field">
              <label className="ui-label" htmlFor={`${id}-transport`}>
                {t("transport.label")}
              </label>
              <select
                id={`${id}-transport`}
                className="ui-input"
                value={transportInfo.available ? flowTransport : ""}
                disabled={!transportInfo.available}
                aria-describedby={transportInfo.available && !transportInfo.only ? undefined : `${id}-transport-hint`}
                onChange={(e) => setTransportChoice({ projectId, mode: e.target.value, directions: { in: Boolean(transportIn?.available), out: Boolean(transportOut?.available) } })}
              >
                <option value="">{t("transport.all")}</option>
                {transportInfo.modes.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label}
                  </option>
                ))}
              </select>
              {transportInfo.available && !transportInfo.only ? null : (
                <span className="tiny" id={`${id}-transport-hint`}>
                  {transportInfo.available ? t(transportInfo.only === "in" ? "transport.onlyIn" : "transport.onlyOut") : t("transport.unavailable")}
                </span>
              )}
            </div>
          ) : null}
          <label className="map-check">
            <input type="checkbox" checked={validatedOnly} onChange={(e) => setValidatedOnly(e.target.checked)} /> {t("validatedOnly")}
          </label>
          </div>
          <span className="map-toolbar-spacer" />
          <div className="map-toolgroup map-toolgroup-view" role="group" aria-label={t("groups.view")}>
          <button type="button" className="map-natbtn" onClick={resetView}>
            {t("nationalView")}
          </button>
          {flowLayer ? (
            <button type="button" className="map-tbtn" aria-pressed={particles && !reducedMotion} disabled={reducedMotion} onClick={() => setParticles((p) => !p)} title={reducedMotion ? t("particlesReduced") : undefined}>
              {t("particles")}
            </button>
          ) : null}
          <button type="button" className="map-tbtn" aria-pressed={view === "table"} onClick={() => setView(view === "map" ? "table" : "map")}>
            {view === "map" ? t("showTable") : t("showMap")}
          </button>
          </div>
        </div>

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
                <ErrorState
                  message={t("geoError")}
                  onRetry={() => {
                    void geoSourceQ.refetch();
                    void unitsQ.refetch();
                  }}
                />
              ) : loadingMap || !geoSourceQ.data ? (
                <MapSkeleton />
              ) : (
                <Canvas
                  theme={theme}
                  source={geoSourceQ.data}
                  basemapUrl={geoMeta?.basemapUrl}
                  land={landQ.data}
                  context={contextQ.data}
                  flowLayer={flowLayer}
                  hubName={hub}
                  reducedMotion={reducedMotion}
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
                  clusterCard={clusterCard}
                  siteLabel={siteLabel}
                  flowsLabel={t("flowsAria")}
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
              <div className="map-layerbar" role="group" aria-label={t("modeAria")}>
                {MAP_MODES.map((m) => (
                  <button key={m} type="button" className="map-seg-btn" aria-pressed={mode === m} onClick={() => changeMode(m)}>
                    {t(`mode.${m}`)}
                  </button>
                ))}
              </div>
              <div className="map-controls" role="toolbar" aria-label={t("controls")}>
                <button type="button" className="map-ctl" onClick={() => handleRef.current?.zoomIn()} aria-label={t("zoomIn")} title={t("zoomIn")}>
                  <span aria-hidden="true">+</span>
                </button>
                <button type="button" className="map-ctl" onClick={() => handleRef.current?.zoomOut()} aria-label={t("zoomOut")} title={t("zoomOut")}>
                  <span aria-hidden="true">−</span>
                </button>
                <button type="button" className="map-ctl" onClick={() => handleRef.current?.resetView()} aria-label={t("resetView")} title={t("resetView")}>
                  <span aria-hidden="true">⟲</span>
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
              {showInset ? (
                <HubInset
                  hubName={hub}
                  periodLabel={shortPeriod}
                  sites={insetSites}
                  boundaries={geoSourceQ.data?.kind === "geojson" ? geoSourceQ.data.data : null}
                  land={landQ.data}
                  selectedId={selection?.kind === "site" ? selection.id : null}
                  onZoom={(bbox) => handleRef.current?.zoomToBounds(bbox)}
                  onSelectSite={(siteId) => setSelection({ kind: "site", id: siteId })}
                />
              ) : null}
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
          <MapTable
            caption={t("table.caption", { indicator: indicator?.label ?? "", period: periodText })}
            flowsCaption={t("table.flowsCaption", { period: periodText })}
            rows={tableRows}
            flows={flowRows}
            minCount={minCount}
            showFlowColumns={flowsKnown}
            kind={kind}
            selection={selection}
            onSelect={setSelection}
          />
        )}

        {indicator ? (
          <MapLegend
            legend={model.legend}
            unit={indicator.unit}
            indicatorLabel={indicator.label}
            references={symbols.references}
            geoMeta={geoMeta}
            hasAlerts={badges.length > 0}
            hasProvisionalDistricts={model.rows.some((r) => r.provisionalShare >= 1)}
            hasProvisionalSites={symbols.collection.features.some((ft: GeoJSON.Feature<GeoJSON.Point>) => ft.properties?.provHigh === 1)}
            noData={!hasData || !fillLegend}
            caption={caption}
            hasPriority={units.some((u) => u.priority)}
            classification={classification}
            onClassification={setUserClassification}
            flowSamples={flowLayer ? flowSamples(flowLayer.scaleMax) : []}
            directions={flowLayer ? directions : []}
            shapes={shapes}
            countsZero={kind === "count"}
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
          histogram={histogram}
        />
      </section>

      {variant === "summary" && !selection ? null : (
      <div className="map-side">
        {indicator && params ? (
          <DetailPanel
            source={source}
            selection={selection}
            params={params}
            level={activeLevel}
            country={country}
            national={national}
            onClose={() => setSelection(null)}
            siteFlows={flowSite && flowsInQ.data && flowsOutQ.data && !flowsInQ.isPlaceholderData && !flowsOutQ.isPlaceholderData ? { entries: flowsInQ.data, exits: flowsOutQ.data } : null}
          />
        ) : (
          <div className="ui-card map-panel">
            <LoadingState rows={4} />
          </div>
        )}
        {aside}
      </div>
      )}
    </div>
  );
}

function loadingFor(...pending: boolean[]): boolean {
  return pending.some(Boolean);
}
