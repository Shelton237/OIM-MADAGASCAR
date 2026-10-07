"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { ReactElement } from "react";
import type { FilterSet, WidgetConfig } from "../types";

/** Renders the map widget. The map feature supplies it (<MapPanel/> in features/map); a placeholder is used otherwise. */
export type MapRenderer = (props: { widget: WidgetConfig; projectId: string; filters: FilterSet }) => ReactElement | null;

interface DashboardContextValue {
  projectId: string;
  /** Dashboard-level filters; widgets override them key by key (R-DB-4). */
  filters: FilterSet;
  /** Reference time used to resolve relative periods; fixed per render pass for stable query keys. */
  now: Date;
  renderMap?: MapRenderer;
  /** Called by widgets once their data is known, to feed the provisional banner (R-VW-1). */
  reportState: (widgetId: string, provisionalShare: number | null) => void;
}

const DashboardContext = createContext<DashboardContextValue | null>(null);

export function DashboardProvider({
  projectId,
  filters,
  renderMap,
  reportState,
  children,
}: {
  projectId: string;
  filters: FilterSet;
  renderMap?: MapRenderer;
  reportState?: (widgetId: string, provisionalShare: number | null) => void;
  children: ReactNode;
}) {
  const [now] = useState(() => new Date());
  const value = useMemo<DashboardContextValue>(
    () => ({ projectId, filters, now, renderMap, reportState: reportState ?? (() => {}) }),
    [projectId, filters, now, renderMap, reportState],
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
