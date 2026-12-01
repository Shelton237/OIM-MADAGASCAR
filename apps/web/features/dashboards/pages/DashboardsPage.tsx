"use client";

import "../styles/dashboards.css";
import { useEffect, useMemo, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { can } from "@mdp/shared";
import { useSession } from "@/features/shell/auth/SessionProvider";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { DataStateBanner } from "@/features/shell/components/DataStateBanner";
import { NoProjectState } from "@/features/shell/components/NoProjectState";
import { Button } from "@/features/shell/ui/Button";
import { ConfirmDialog } from "@/features/shell/ui/ConfirmDialog";
import { SelectField, TextField, FormError } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { useToast } from "@/features/shell/ui/Toast";
import { isApiError } from "@/features/shell/lib/api";
import { createDashboard, deleteDashboard, resetDefaultDashboard, updateDashboard } from "../api/endpoints";
import { useDashboard, useDashboards } from "../api/hooks";
import { DashboardGrid } from "../builder/DashboardGrid";
import { WidgetEditor } from "../builder/WidgetEditor";
import { FilterEditor } from "../filters/FilterEditor";
import { DashboardProvider, MAP_MODES, useProvisionalCollector, type MapMode, type MapRenderer } from "../lib/context";
import { formatIsoDay } from "../lib/format";
import { resolvePeriod, roundScope, scopePeriod } from "../lib/filters";
import { ScreenFilters } from "@/features/shell/context/FilterSlotContext";
import { RoundScopeNote } from "../ui/RoundScopeNote";
import { SituationBrief } from "../ui/SituationBrief";
import type { RoundSummary } from "@/features/shell/lib/context-api";
import { parseZone } from "../lib/zone";
import { useIndicators, useSiteSummary } from "../api/hooks";
import { localized } from "../lib/localized";
import { ReferenceLayout, useArrangement } from "./ReferenceLayout";
import { move, newWidget, resize } from "../lib/widgets";
import { useUrlParam } from "../lib/url-state";
import { useRefetchOnLocaleChange } from "../lib/locale-refresh";
import { WIDGET_TYPES, type DashboardConfig, type DashboardDraft, type FilterSet, type Visibility, type WidgetConfig, type WidgetType } from "../types";

const EMPTY_FILTERS: FilterSet = { period: { kind: "preset", preset: "last30" } };

/** Entry used by the route: reads the project in focus from the shell context. */
export function DashboardsPage({ renderMap }: { renderMap?: MapRenderer }) {
  const t = useTranslations("dash");
  const { projectId, project, projectsLoading, projectsError, projectsFailure, refetchProjects, rounds, roundId } = useProjectContext();
  if (projectsLoading) return <LoadingState />;
  if (projectsError) return <ErrorState error={projectsFailure} onRetry={refetchProjects} />;
  if (!projectId)
    return (
      <section aria-labelledby="dash-title">
        <h1 id="dash-title">{t("title")}</h1>
        <NoProjectState />
      </section>
    );
  const round = rounds.find((r) => r.id === roundId) ?? null;
  return <ProjectDashboards projectId={projectId} projectName={project?.name} roundLabel={round?.label} round={round} renderMap={renderMap} />;
}

export interface ProjectDashboardsProps {
  projectId: string;
  /** Shown in the sub-title of the page. */
  projectName?: string;
  roundLabel?: string;
  /** Round in focus: its dates restrict every figure of the page. Null or absent: all rounds. */
  round?: RoundSummary | null;
  renderMap?: MapRenderer;
}

export function ProjectDashboards({ projectId, projectName, roundLabel, round, renderMap }: ProjectDashboardsProps) {
  const scope = useMemo(() => roundScope(round), [round]);
  const t = useTranslations("dash");
  const tr = useTranslations("dsb.ref");
  const locale = useLocale();
  const tb = useTranslations("dsb.builder");
  const tw = useTranslations("dsb.widget.type");
  const format = useFormatter();
  const { notify } = useToast();
  const qc = useQueryClient();
  useRefetchOnLocaleChange();
  const { user } = useSession();
  const canBuild = can(user, "dashboard:build", { id: projectId, countryId: user.countryId });

  const list = useDashboards(projectId);
  const urlId = useUrlParam("d");
  const defaultId = list.data?.find((d) => d.isDefault)?.id ?? list.data?.[0]?.id;
  const selectedId = urlId.value && list.data?.some((d) => d.id === urlId.value) ? urlId.value : defaultId;
  const detail = useDashboard(selectedId);
  const config = detail.data;

  const [draft, setDraft] = useState<(DashboardDraft & { id?: string; isDefault?: boolean }) | null>(null);
  const [viewFilters, setViewFilters] = useState<FilterSet>({});
  const [editing, setEditing] = useState<WidgetConfig | null>(null);
  const [addType, setAddType] = useState<WidgetType>("keyFigure");
  const [confirm, setConfirm] = useState<"delete" | "reset" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const provisional = useProvisionalCollector();
  const modeParam = useUrlParam("mode");
  const mode: MapMode = MAP_MODES.find((m) => m === modeParam.value) ?? "origin";
  const siteSummary = useSiteSummary(projectId);
  const zone = parseZone(localized(siteSummary.data?.zone, locale));
  const indicators = useIndicators(projectId);

  useEffect(() => {
    if (config) setViewFilters(config.filters);
  }, [config]);

  const save = useMutation({
    mutationFn: (d: DashboardDraft & { id?: string }) => {
      const { id, ...body } = d;
      const payload: DashboardDraft = { name: body.name, description: body.description, visibility: body.visibility, filters: body.filters, widgets: body.widgets };
      return id ? updateDashboard(id, payload) : createDashboard(projectId, payload);
    },
    onSuccess: async (saved: DashboardConfig) => {
      await qc.invalidateQueries({ queryKey: ["dash", "dashboards", projectId] });
      qc.setQueryData(["dash", "dashboard", saved.id], saved);
      urlId.set(saved.id);
      setDraft(null);
      setError(null);
      notify(tb("saved"));
    },
    onError: (e) => setError(isApiError(e) ? e.message : tb("saveError")),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteDashboard(id),
    onSuccess: async () => {
      setConfirm(null);
      setDraft(null);
      urlId.set(null);
      await qc.invalidateQueries({ queryKey: ["dash", "dashboards", projectId] });
      notify(tb("deleted"));
    },
    onError: (e) => setError(isApiError(e) ? e.message : tb("saveError")),
  });

  const reset = useMutation({
    mutationFn: (id: string) => resetDefaultDashboard(id),
    onSuccess: async (restored) => {
      setConfirm(null);
      setDraft(null);
      qc.setQueryData(["dash", "dashboard", restored.id], restored);
      notify(tb("restored"));
    },
    onError: (e) => setError(isApiError(e) ? e.message : tb("saveError")),
  });

  const active = draft ?? config ?? null;
  const filters = draft ? draft.filters : viewFilters;
  const widgets = active?.widgets ?? [];

  const providerFilters = useMemo(() => filters, [filters]);
  const setMapMode = modeParam.set;
  // The reading is chosen with the layer switcher on the map itself and kept in the URL (?mode=), so a link reopens it.
  const mapContext = useMemo(
    () => ({ mode, onModeChange: (m: MapMode) => setMapMode(m === "origin" ? null : m), hubName: zone?.hub, summary: null }),
    [mode, setMapMode, zone?.hub],
  );
  // The reference layout is the reading view of the default dashboard; editing always uses the flat grid with its controls.
  const arrangement = useArrangement(widgets, config?.isDefault && !draft ? indicators.data : undefined);

  function startEdit() {
    if (!config) return;
    setDraft({ id: config.id, isDefault: config.isDefault, name: config.name, description: config.description, visibility: config.visibility, filters: config.filters, widgets: config.widgets });
  }
  function startNew() {
    setDraft({ name: "", visibility: "private", filters: EMPTY_FILTERS, widgets: [] });
  }
  function patchDraft(patch: Partial<DashboardDraft>) {
    setDraft((d) => (d ? { ...d, ...patch } : d));
  }
  function patchWidgets(fn: (list: WidgetConfig[]) => WidgetConfig[]) {
    setDraft((d) => (d ? { ...d, widgets: fn(d.widgets) } : d));
  }

  if (list.isPending) return <LoadingState />;
  if (list.isError) return <ErrorState message={tb("loadError")} error={list.error} onRetry={() => void list.refetch()} />;

  const periodEnd = scopePeriod(resolvePeriod(viewFilters.period), scope).to;
  const subtitle = [
    projectName,
    roundLabel,
    zone ? (zone.hub && zone.region ? tr("zoneRegion", { hub: zone.hub, region: zone.region }) : zone.text) : null,
    periodEnd ? formatIsoDay(periodEnd, locale, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const toolbar = (
    <div className="dsb-toolbar">
      {list.data.length > 0 ? (
        <SelectField label={tb("dashboard")} value={selectedId ?? ""} onChange={(e) => urlId.set(e.target.value)}>
          {list.data.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
              {d.isDefault ? ` (${tb("defaultTag")})` : ""}
            </option>
          ))}
        </SelectField>
      ) : null}
      {canBuild ? (
        <>
          <Button onClick={startEdit} disabled={!config}>
            {tb("editShort")}
          </Button>
          <Button variant="primary" onClick={startNew}>
            {tb("new")}
          </Button>
        </>
      ) : null}
    </div>
  );

  const noDashboards = list.data.length === 0 && !draft;
  const dashboardOwner = config && (config.ownerId === user.id || canBuild);

  return (
    <section aria-labelledby="dash-title" className="dsb-page">
      <DataStateBanner share={provisional.known ? provisional.max : null} upTo={provisional.known > 1} />
      <div className="dsb-pagehead">
        <div>
          <h1 id="dash-title">
            {draft ? (draft.id ? tb("editing", { name: draft.name }) : tb("creating")) : config?.isDefault ? t("title") : (config?.name ?? t("title"))}
          </h1>
          {config && !draft ? (
            <>
              {subtitle ? <p className="small dsb-subtitle-line">{subtitle}</p> : null}
              <ScreenFilters />
          <RoundScopeNote round={round} />
              {!config.isDefault ? (
                <p className="small">
                  {tb("subtitle", {
                    visibility: config.visibility === "project" ? tb("visibilityProject") : tb("visibilityPrivate"),
                    date: format.dateTime(new Date(config.updatedAt), { dateStyle: "medium" }),
                  })}
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {draft ? (
        <div className="ui-card dsb-editbar">
          {error ? <FormError>{error}</FormError> : null}
          <div className="dsb-row">
            <TextField label={tb("name")} value={draft.name} onChange={(e) => patchDraft({ name: e.target.value })} maxLength={120} />
            <SelectField
              label={tb("visibility")}
              help={tb("visibilityHelp")}
              value={draft.visibility}
              onChange={(e) => patchDraft({ visibility: e.target.value as Visibility })}
            >
              <option value="private">{tb("visibilityPrivate")}</option>
              <option value="project">{tb("visibilityProject")}</option>
            </SelectField>
          </div>
          <div className="dsb-row dsb-add">
            <SelectField label={tb("addType")} value={addType} onChange={(e) => setAddType(e.target.value as WidgetType)}>
              {WIDGET_TYPES.map((type) => (
                <option key={type} value={type}>
                  {tw(type)}
                </option>
              ))}
            </SelectField>
            <Button
              onClick={() => {
                const w = newWidget(addType);
                patchWidgets((l) => [...l, w]);
                setEditing(w);
              }}
            >
              {tb("addWidget")}
            </Button>
          </div>
          <details className="dsb-details">
            <summary>{tb("globalFilters")}</summary>
            <p className="tiny">{tb("globalFiltersHelp")}</p>
            <FilterEditor projectId={projectId} value={draft.filters} onChange={(f) => patchDraft({ filters: f })} idPrefix="gf" />
          </details>
          <div className="dsb-actions">
            <Button
              variant="primary"
              disabled={save.isPending || draft.name.trim() === ""}
              aria-busy={save.isPending}
              onClick={() => save.mutate({ ...draft, name: draft.name.trim() })}
            >
              {tb("save")}
            </Button>
            <Button
              onClick={() => {
                setDraft(null);
                setError(null);
              }}
            >
              {tb("cancel")}
            </Button>
            {draft.id && draft.isDefault ? <Button onClick={() => setConfirm("reset")}>{tb("restoreDefault")}</Button> : null}
            {draft.id && !draft.isDefault && dashboardOwner ? (
              <Button variant="danger" onClick={() => setConfirm("delete")}>
                {tb("delete")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="dsb-viewbar">
          <details className="ui-card dsb-filterbar">
            <summary>{tb("filters")}</summary>
            <p className="tiny">{tb("viewFiltersHelp")}</p>
            <FilterEditor projectId={projectId} value={viewFilters} onChange={setViewFilters} idPrefix="vf" />
          </details>
          {toolbar}
        </div>
      )}

      {noDashboards ? (
        <EmptyState
          action={
            canBuild ? (
              <Button variant="primary" onClick={startNew}>
                {tb("new")}
              </Button>
            ) : null
          }
        >
          {tb("noDashboards")}
        </EmptyState>
      ) : !draft && (detail.isPending || (config?.isDefault && indicators.isPending)) ? (
        <LoadingState />
      ) : !draft && detail.isError ? (
        <ErrorState message={tb("loadError")} error={detail.error} onRetry={() => void detail.refetch()} />
      ) : widgets.length === 0 ? (
        <EmptyState
          action={
            canBuild && !draft && config ? (
              <Button variant="primary" onClick={startEdit}>
                {t("start.addWidgets")}
              </Button>
            ) : null
          }
        >
          {tb("emptyDashboard")}
        </EmptyState>
      ) : (
        <DashboardProvider projectId={projectId} filters={providerFilters} scope={scope} renderMap={renderMap} map={mapContext} reportState={provisional.report}>
          {config?.isDefault && !draft ? <SituationBrief /> : null}
          {arrangement ? (
            <ReferenceLayout a={arrangement} hubName={zone?.hub} indicators={indicators.data ?? []} />
          ) : (
            <DashboardGrid
              widgets={widgets}
              editing={
                draft
                  ? {
                      onEdit: (id) => setEditing(widgets.find((w) => w.id === id) ?? null),
                      onMove: (id, d) => patchWidgets((l) => move(l, l.findIndex((w) => w.id === id), d)),
                      onResize: (id, d) => patchWidgets((l) => l.map((w) => (w.id === id ? resize(w, d) : w))),
                      onRemove: (id) => patchWidgets((l) => l.filter((w) => w.id !== id)),
                    }
                  : undefined
              }
            />
          )}
        </DashboardProvider>
      )}

      {editing && draft ? (
        <WidgetEditor
          projectId={projectId}
          initial={editing}
          inheritedFormId={draft.filters.formId}
          onCancel={() => setEditing(null)}
          onSave={(w) => {
            patchWidgets((l) => l.map((x) => (x.id === w.id ? w : x)));
            setEditing(null);
          }}
        />
      ) : null}

      {confirm === "delete" && draft?.id ? (
        <ConfirmDialog
          danger
          title={tb("deleteTitle")}
          confirmLabel={tb("delete")}
          busy={remove.isPending}
          error={error}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            remove.mutate(draft.id as string);
          }}
        >
          {tb("deleteBody", { name: draft.name })}
        </ConfirmDialog>
      ) : null}
      {confirm === "reset" && draft?.id ? (
        <ConfirmDialog
          title={tb("restoreTitle")}
          confirmLabel={tb("restoreDefault")}
          busy={reset.isPending}
          error={error}
          onCancel={() => setConfirm(null)}
          onConfirm={() => reset.mutate(draft.id as string)}
        >
          {tb("restoreBody")}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
