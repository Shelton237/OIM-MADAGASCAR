"use client";

import "../styles/dashboards.css";
import "../styles/fmp.css";
import "../styles/flows.css";
import Link from "next/link";
import { useEffect, useId, useMemo, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { DataIcon } from "@/features/collection/icons";
import { DataStateBanner } from "@/features/shell/components/DataStateBanner";
import { NoProjectState } from "@/features/shell/components/NoProjectState";
import { ScreenFilters } from "@/features/shell/context/FilterSlotContext";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import type { RoundSummary } from "@/features/shell/lib/context-api";
import { SelectField } from "@/features/shell/ui/Fields";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { fetchFlowsOverview, type FlowFigure, type FlowsOverview } from "../api/endpoints";
import { useSites } from "../api/hooks";
import { FlowChart } from "../charts/FlowChart";
import { mapWindow, roundScope } from "../lib/filters";
import { useProvisionalCollector } from "../lib/context";
import { localized } from "../lib/localized";
import { useRefetchOnLocaleChange } from "../lib/locale-refresh";
import { useUrlParam } from "../lib/url-state";
import { FlowsTabs } from "../ui/FlowsTabs";
import { BarRows, SeriesTable } from "../ui/primitives";
import { RoundScopeNote } from "../ui/RoundScopeNote";

/** Route entry: the project and the round in focus come from the shell context. */
export function FlowsPage() {
  const t = useTranslations("flows");
  const { project, projectId, projectsLoading, projectsError, projectsFailure, refetchProjects, rounds, roundId } = useProjectContext();
  if (projectsLoading) return <LoadingState />;
  if (projectsError) return <ErrorState message={t("error")} error={projectsFailure} onRetry={refetchProjects} />;
  if (!projectId)
    return (
      <section aria-labelledby="flows-title">
        <h1 id="flows-title">{t("title")}</h1>
        <NoProjectState />
      </section>
    );
  return <ProjectFlows key={projectId} projectId={projectId} projectName={project?.name ?? ""} round={rounds.find((r) => r.id === roundId) ?? null} />;
}

/**
 * Flows and analyses (reference mock-up 09): the flows of the project over the period, for all the monitoring
 * points or one of them. Every figure comes from GET /api/analytics/flows-overview, which reads the indicators the
 * project configured for its monitoring points; a figure hidden by the minimal cell size is said to be hidden, and a
 * role the project has not configured is said to be missing, never shown as zero.
 */
export function ProjectFlows({ projectId, projectName, round = null }: { projectId: string; projectName: string; round?: RoundSummary | null }) {
  const t = useTranslations("flows");
  const tg = useTranslations("adm.geoImport.siteType");
  const locale = useLocale();
  const format = useFormatter();
  const periodId = useId();
  useRefetchOnLocaleChange();
  const scope = useMemo(() => roundScope(round), [round]);
  const sites = useSites(projectId);
  const siteParam = useUrlParam("site");
  const siteId = (sites.data ?? []).some((s) => s.id === siteParam.value) ? (siteParam.value as string) : "";
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const invalid = Boolean(from && to && from > to);
  const window = useMemo(() => (from && to && !invalid ? mapWindow({ kind: "range", from, to }, scope) : scope), [from, to, invalid, scope]);
  const provisional = useProvisionalCollector();

  const overview = useQuery({
    queryKey: ["dash", "flows-overview", projectId, window?.from ?? null, window?.to ?? null, siteId, locale],
    queryFn: ({ signal }) => fetchFlowsOverview(projectId, { ...(window ? { from: window.from, to: window.to } : {}), ...(siteId ? { siteId } : {}) }, signal),
    placeholderData: (previous) => previous,
  });
  const o = overview.data;
  const share = o ? o.provisionalShare : null;
  const report = provisional.report;
  useEffect(() => {
    report("flows-overview", share);
    return () => report("flows-overview", null);
  }, [report, share]);

  const day = (iso: string) => format.dateTime(new Date(`${iso}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const siteTypeLabel = (type: string | null) => (type && tg.has(type) ? tg(type) : (type ?? t("sites.noType")));

  return (
    <section aria-labelledby="flows-title" className="dsb-page flows">
      <DataStateBanner share={provisional.known ? provisional.max : null} />
      <div className="flows-head">
        <h1 id="flows-title">{t("title")}</h1>
        <p className="small">{t("subtitle")}</p>
      </div>

      <div className="flows-filterbar">
        <ScreenFilters />
        <fieldset className="flows-period">
          <legend>{t("period.legend")}</legend>
          <div className="ui-field">
            <label className="ui-label" htmlFor={`${periodId}-from`}>
              {t("period.from")}
            </label>
            <input id={`${periodId}-from`} className="ui-input" type="date" value={from} min={scope?.from} max={to || scope?.to} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="ui-field">
            <label className="ui-label" htmlFor={`${periodId}-to`}>
              {t("period.to")}
            </label>
            <input id={`${periodId}-to`} className="ui-input" type="date" value={to} min={from || scope?.from} max={scope?.to} onChange={(e) => setTo(e.target.value)} aria-invalid={invalid || undefined} />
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
        <SelectField label={t("site.label")} value={siteId} onChange={(e) => siteParam.set(e.target.value || null)}>
          <option value="">{t("site.all")}</option>
          {(sites.data ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {localized(s.name, locale, s.shortName)}
            </option>
          ))}
        </SelectField>
      </div>
      <RoundScopeNote round={round} />
      {invalid || (from ? !to : Boolean(to)) ? (
        <p className="small" role={invalid ? "alert" : "status"}>
          {invalid ? t("period.invalid") : t("period.partial")}
        </p>
      ) : null}

      <div className="flows-tabsrow">
        <FlowsTabs />
        <Link className="flows-survey" href="/fms">
          <DataIcon name="external" size={18} />
          {t("survey")}
        </Link>
      </div>

      {overview.isPending ? (
        <LoadingState rows={4} />
      ) : overview.isError || !o ? (
        <ErrorState message={t("error")} error={overview.error} onRetry={() => void overview.refetch()} />
      ) : (
        <div aria-busy={overview.isFetching || undefined}>
          <ul className="flows-tiles">
            <Tile tone="brand" icon="layers" label={t("tiles.observed")} figure={o.totals.observed} min={o.minCount} />
            <Tile tone="success" icon="download" label={t("tiles.entries")} figure={o.totals.entries} min={o.minCount} />
            <Tile tone="warning" icon="external" label={t("tiles.exits")} figure={o.totals.exits} min={o.minCount} />
          </ul>

          <div className="flows-pair">
            <section className="ui-card" aria-labelledby="flows-weekly">
              <h2 id="flows-weekly">
                <DataIcon name="chart" size={22} />
                {t("weekly.title")}
              </h2>
              <Weekly overview={o} title={t("weekly.title")} />
            </section>
            <section className="ui-card" aria-labelledby="flows-transport">
              <h2 id="flows-transport">
                <DataIcon name="table" size={22} />
                {t("transport.title")}
              </h2>
              <Transport overview={o} />
            </section>
          </div>

          <div className="flows-pair flows-pair-wide">
            <section className="ui-card" aria-labelledby="flows-sites">
              <h2 id="flows-sites">
                <DataIcon name="pin" size={22} />
                {t("sites.title")}
              </h2>
              {o.sites.length === 0 ? (
                <p className="small">{t("sites.empty")}</p>
              ) : (
                <>
                  <div className="ui-tablewrap">
                    <table className="ui-table flows-sites-table">
                      <caption className="sr-only">{t("sites.caption")}</caption>
                      <thead>
                        <tr>
                          <th scope="col">{t("sites.site")}</th>
                          <th scope="col">{t("sites.type")}</th>
                          <th scope="col" className="num">
                            {t("sites.passages")}
                          </th>
                          <th scope="col" className="num">
                            {t("sites.entries")}
                          </th>
                          <th scope="col" className="num">
                            {t("sites.exits")}
                          </th>
                          <th scope="col" className="num">
                            {t("sites.share")}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {o.sites.map((s) => (
                          <tr key={s.id}>
                            <th scope="row">
                              <Link href={`/fmp?site=${s.id}`} title={t("sites.open", { site: s.name })}>
                                {s.name}
                              </Link>
                              {s.code ? <span className="tiny flows-site-code">{s.code}</span> : null}
                            </th>
                            <td>{siteTypeLabel(s.type)}</td>
                            <td className="num">
                              <Figure figure={s.passages} min={o.minCount} />
                            </td>
                            <td className="num">
                              <Figure figure={s.entries} min={o.minCount} />
                            </td>
                            <td className="num">
                              <Figure figure={s.exits} min={o.minCount} />
                            </td>
                            <td className="num">{s.share === null ? "-" : format.number(s.share / 100, { style: "percent", maximumFractionDigits: 1 })}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {o.sites.some((s) => s.passages?.suppressed) ? <p className="small">{t("sites.shareHidden", { min: o.minCount })}</p> : null}
                </>
              )}
            </section>
            <section className="ui-card flows-map" aria-labelledby="flows-map">
              <h2 id="flows-map">
                <DataIcon name="pin" size={22} />
                {t("map.title")}
              </h2>
              <p>{t("map.text")}</p>
              <Link className="ui-btn" data-variant="secondary" href="/map">
                {t("map.link")}
              </Link>
            </section>
          </div>

          <div className="flows-analysed" role="note">
            <DataIcon name="list" size={22} />
            <div>
              <b>
                {t("analysed.title")} : {o.from && o.to ? t("analysed.range", { from: day(o.from), to: day(o.to) }) : t("analysed.all")}
              </b>
              <span className="small">
                {round ? `${t("analysed.round", { round: round.label })} · ` : ""}
                {t("analysed.project", { project: projectName })}
              </span>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/** A figure, or the reason it is not shown: hidden by the minimal cell size, or role not configured in the project. */
function Figure({ figure, min }: { figure: FlowFigure | null; min: number }) {
  const t = useTranslations("flows");
  const format = useFormatter();
  if (!figure) return <span className="flows-muted">{t("tiles.notConfigured")}</span>;
  if (figure.suppressed || figure.value === null) return <span title={t("tiles.hidden", { min })}>{t("sites.hidden", { min })}</span>;
  return <>{format.number(figure.value)}</>;
}

function Tile({ tone, icon, label, figure, min }: { tone: "brand" | "success" | "warning"; icon: "layers" | "download" | "external"; label: string; figure: FlowFigure | null; min: number }) {
  const t = useTranslations("flows");
  const format = useFormatter();
  const hidden = Boolean(figure && (figure.suppressed || figure.value === null));
  return (
    <li data-tone={tone}>
      <span className="flows-tile-ico">
        <DataIcon name={icon} size={26} />
      </span>
      <span className="flows-tile-text">
        <span className="flows-tile-label">{label}</span>
        <b className={hidden || !figure ? "flows-tile-value flows-tile-note" : "flows-tile-value num"}>
          {!figure ? t("tiles.notConfigured") : hidden ? t("tiles.hidden", { min }) : format.number(figure.value as number)}
        </b>
      </span>
    </li>
  );
}

/** Entries and exits week by week: the chart, its legend, and the same data as a table for assistive technologies. */
function Weekly({ overview: o, title }: { overview: FlowsOverview; title: string }) {
  const t = useTranslations("flows");
  const locale = useLocale();
  const empty = o.weekly.length === 0 || o.weekly.every((s) => s.points.every((p) => p.y === null || p.y === 0));
  // Every series hidden by the small-cell rule: say so, an "empty" message would read as "no movement".
  const hidden = o.weekly.length > 0 && o.weekly.every((s) => s.points.length > 0 && s.points.every((p) => p.y === null));
  if (hidden) return <p className="small">{t("weekly.hidden", { min: o.minCount })}</p>;
  if (empty) return <p className="small">{t("weekly.empty")}</p>;
  // The chart and its legend take their series colours from the scope of the monitoring point screens (`.fmp`).
  return (
    <div className="fmp flows-weekly">
      <ul className="fmp-legend" aria-hidden="true">
        {o.weekly.slice(0, 2).map((s, i) => (
          <li key={s.key}>
            <i style={{ background: i === 0 ? "var(--fmp-navy)" : "var(--fmp-sky)" }} />
            {localized(s.label, locale, s.key)}
          </li>
        ))}
      </ul>
      <FlowChart series={o.weekly} label={title} tickEvery={Math.max(1, Math.ceil((o.weekly[0]?.points.length ?? 0) / 6))} />
      <div className="sr-only">
        <SeriesTable series={o.weekly} caption={title} suppressedLabel="-" />
      </div>
    </div>
  );
}

/** Transport modes as shares of the answers, with their base; hidden as a whole when the base is too small. */
function Transport({ overview: o }: { overview: FlowsOverview }) {
  const t = useTranslations("flows");
  const locale = useLocale();
  if (!o.configured.transport) return <p className="small">{t("transport.notConfigured")}</p>;
  const rows = o.transport.rows;
  if (rows.length === 0 || o.transport.base === 0) return <p className="small">{t("transport.empty")}</p>;
  if (rows.some((r) => r.suppressed)) return <p className="small">{t("transport.hidden", { min: o.minCount })}</p>;
  return (
    <>
      <BarRows items={rows.map((r) => ({ key: r.key, label: localized(r.label, locale), valueText: r.share === null ? "-" : `${r.share} %`, fill: r.share ?? 0 }))} />
      <p className="tiny">{t("transport.base", { count: o.transport.base })}</p>
    </>
  );
}
