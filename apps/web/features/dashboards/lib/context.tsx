"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { ReactElement } from "react";
import type { FilterSet, WidgetConfig } from "../types";
import type { PeriodScope } from "./filters";

/** Renders the map widget. The map feature supplies it (<MapPanel/> in features/map); a placeholder is used otherwise. */
export type MapRenderer = (props: {
  widget: WidgetConfig;
  projectId: string;
  filters: FilterSet;
  /** Dates of the round in focus: the map must not show a day outside them. Null: all rounds. */
  scope: PeriodScope | null;
  /** Reading of the map (layer switcher on the map), kept in the URL by the page. */
  mode: MapMode;
  /** Called when the user picks another reading on the map. */
  onModeChange?: (mode: MapMode) => void;
  /** Name of the hub where the monitoring points are grouped (from the project zone), when known. */
  hubName?: string;
  /** Entries and exits of the last day with the indicators behind them, so the map can follow its own time slider. */
  summary: MapSummary | null;
  /** Blocks of the dashboard to show in the side column of the map (national panel, data quality). */
  aside?: ReactNode;
  /** Overview on the default dashboard: the full map lives on its own screen. */
  variant?: "full" | "summary";
}) => ReactElement | null;

/** Readings of the map: same values as `MapMode` of features/map (origins, destinations, both, alerts, points). */
export type MapMode = "origin" | "destination" | "both" | "alerts" | "points";
export const MAP_MODES: readonly MapMode[] = ["origin", "destination", "both", "alerts", "points"];
export interface MapSummary {
  entries: number;
  exits: number;
  /** Indicators of the figures (all movements, entries): the map recomputes them for the period it displays. */
  indicators?: { total: string; entries: string };
}

/** What the page tells the map about the dashboard around it. */
export interface MapContext {
  mode: MapMode;
  onModeChange?: (mode: MapMode) => void;
  hubName?: string;
  summary: MapSummary | null;
}

interface DashboardContextValue {
  projectId: string;
  /** Dashboard-level filters; widgets override them key by key (R-DB-4). */
  filters: FilterSet;
  /** Dates of the round in focus; every query of the page is restricted to them. Null: all rounds. */
  scope: PeriodScope | null;
  /** Reference time used to resolve relative periods; fixed per render pass for stable query keys. */
  now: Date;
  renderMap?: MapRenderer;
  map: MapContext;
  /** Called by widgets once their data is known, to feed the provisional banner (R-VW-1). */
  reportState: (widgetId: string, provisionalShare: number | null) => void;
}

const DEFAULT_MAP: MapContext = { mode: "origin", summary: null };

const DashboardContext = createContext<DashboardContextValue | null>(null);

export function DashboardProvider({
  projectId,
  filters,
  scope,
  renderMap,
  map,
  reportState,
  children,
}: {
  projectId: string;
  filters: FilterSet;
  scope?: PeriodScope | null;
  renderMap?: MapRenderer;
  map?: MapContext;
  reportState?: (widgetId: string, provisionalShare: number | null) => void;
  children: ReactNode;
}) {
  const [now] = useState(() => new Date());
  const value = useMemo<DashboardContextValue>(
    () => ({ projectId, filters, scope: scope ?? null, now, renderMap, map: map ?? DEFAULT_MAP, reportState: reportState ?? (() => {}) }),
    [projectId, filters, scope, now, renderMap, map, reportState],
  );
  return <DashboardContext.Provider value={value}>{children}</DashboardContext.Provider>;
}

export function useDashboardContext(): DashboardContextValue {
  const value = useContext(DashboardContext);
  if (!value) throw new Error("useDashboardContext must be used inside DashboardProvider");
  return value;
}

/** Collects the provisional share each widget reports; the maximum drives the page banner. */
export function useProvisionalCollector() {
  const [shares, setShares] = useState<Record<string, number>>({});
  const report = useCallback((id: string, share: number | null) => {
    setShares((current) => {
      if (share === null) {
        if (!(id in current)) return current;
        const { [id]: _removed, ...rest } = current;
        void _removed;
        return rest;
      }
      return current[id] === share ? current : { ...current, [id]: share };
    });
  }, []);
  const values = Object.values(shares);
  return { report, max: values.length ? Math.max(...values) : 0, known: values.length };
}
