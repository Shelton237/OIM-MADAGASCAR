"use client";

import { DashboardsPage } from "@/features/dashboards/pages/DashboardsPage";
import { MapPanel } from "@/features/map";

/** Client wrapper: a render function cannot cross the server/client boundary, so the map is wired here. */
export function HomeDashboards() {
  return (
    <DashboardsPage
      renderMap={({ projectId, mode, hubName, summary, aside }) => (
        <MapPanel country="MG" projectId={projectId} mode={mode} hubName={hubName} summary={summary} aside={aside} />
      )}
    />
  );
}
