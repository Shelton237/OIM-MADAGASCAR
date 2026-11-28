"use client";

import { useId, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { mapWindow, roundScope } from "@/features/dashboards/lib/filters";
import { ScreenFilters } from "@/features/shell/context/FilterSlotContext";
import { RoundScopeNote } from "@/features/dashboards/ui/RoundScopeNote";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner } from "@/features/shell/ui/Tags";
import { MapPanel } from "./MapPanel";

/**
 * Mobility map as a screen of its own (reference mock-up 03): the interactive map of the project in focus, limited to
 * the round in focus. The boundaries are the demonstration background until an official, versioned reference is
 * imported; the screen says so instead of presenting them as official.
 */
export function MapPage() {
  const t = useTranslations("mapPage");
  const { project, projectId, projectsLoading, projectsError, projectsFailure, refetchProjects, rounds, roundId } = useProjectContext();
  const round = rounds.find((r) => r.id === roundId) ?? null;
  const scope = useMemo(() => roundScope(round), [round]);
  // Period of the screen (reference mock-up 03): both dates, inside the round in focus when there is one.
  const id = useId();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const invalid = Boolean(from && to && from > to);
  const window = useMemo(() => (from && to && !invalid ? mapWindow({ kind: "range", from, to }, scope) : scope), [from, to, invalid, scope]);
  if (projectsLoading) return <LoadingState />;
  if (projectsError) return <ErrorState error={projectsFailure} onRetry={refetchProjects} />;
  if (!projectId) return <EmptyState>{t("noProject")}</EmptyState>;
  return (
    <section aria-labelledby="map-page-title" className="map-page">
      <h1 id="map-page-title">{t("title")}</h1>
      <p className="small">{project ? t("subtitle", { project: project.name }) : null}</p>
      <div className="map-filterbar">
        <ScreenFilters />
        <fieldset className="map-period">
          <legend>{t("period.legend")}</legend>
          <div className="ui-field">
            <label className="ui-label" htmlFor={`${id}-from`}>
              {t("period.from")}
            </label>
            <input id={`${id}-from`} className="ui-input" type="date" value={from} min={scope?.from} max={to || scope?.to} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="ui-field">
            <label className="ui-label" htmlFor={`${id}-to`}>
              {t("period.to")}
            </label>
            <input id={`${id}-to`} className="ui-input" type="date" value={to} min={from || scope?.from} max={scope?.to} onChange={(e) => setTo(e.target.value)} aria-invalid={invalid || undefined} />
          </div>
          <button
            type="button"
            className="ui-btn"
            data-variant="secondary"
            disabled={!from && !to}
            onClick={() => {
              setFrom("");
              setTo("");
            }}
          >
            {t("period.reset")}
          </button>
        </fieldset>
      </div>
      <RoundScopeNote round={round} />
      <p className="small" role={invalid ? "alert" : undefined}>
        {invalid ? t("period.invalid") : from && to ? t("period.applied") : from || to ? t("period.partial") : t("period.none")}
      </p>
      {/* Without self-hosted tiles the boundaries come from the demonstration GeoJSON (geo/providers.ts). */}
      {process.env.NEXT_PUBLIC_MAP_PMTILES_URL ? null : <Banner tone="info">{t("demoBackground")}</Banner>}
      <MapPanel country="MG" projectId={projectId} window={window} fit="territory" />
    </section>
  );
}
