"use client";

import { mapWindow } from "@/features/dashboards/lib/filters";
import { DashboardsPage } from "@/features/dashboards/pages/DashboardsPage";
import { MapPanel } from "@/features/map";

/** Client wrapper: a render function cannot cross the server/client boundary, so the map is wired here. */
export function HomeDashboards() {
  return (
    <DashboardsPage
      renderMap={({ projectId, scope, filters, mode, onModeChange, hubName, summary, aside, variant }) => (
        <MapPanel country="MG" projectId={projectId} window={mapWindow(filters.period, scope)} mode={mode} onModeChange={onModeChange} hubName={hubName} summary={summary} aside={aside} variant={variant} fit={variant === "summary" ? "territory" : "country"} />
      )}
    />
  );
}
