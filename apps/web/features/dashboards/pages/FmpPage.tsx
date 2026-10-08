"use client";

import "../styles/dashboards.css";
import { useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { can } from "@mdp/shared";
import { useSession } from "@/features/shell/auth/SessionProvider";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { DataStateBanner } from "@/features/shell/components/DataStateBanner";
import { SelectField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import {
  fetchFlowSeries,
  fetchSiteDestinations,
  fetchSiteKpis,
  fetchSiteMeta,
  fetchSiteOrigins,
  fetchSiteProfile,
  fetchSiteSummary,
} from "../api/endpoints";
import { useSites } from "../api/hooks";
import { ChartBody } from "../widgets/bodies";
import { PeriodPicker, usePeriodDates } from "../filters/PeriodPicker";
import { DEFAULT_MIN_COUNT, hoursSince, sampleStatus } from "../lib/format";
import { useProvisionalCollector } from "../lib/context";
import { localized } from "../lib/localized";
import { useUrlParam } from "../lib/url-state";
import type { PeriodPreset, QuerySpec, ShareTable, Site, SiteMeta } from "../types";
import { BarRows, KpiCard, MiniDonut, SplitBar } from "../ui/primitives";
import { QueryFrame } from "../ui/QueryFrame";
import { WidgetFrame } from "../ui/WidgetFrame";
import { DashboardProvider } from "../lib/context";

/** Route entry: project in focus comes from the shell context. */
export function FmpPage() {
  const t = useTranslations("fmp");
  const { projectId, projectsLoading, projectsError } = useProjectContext();
  if (projectsLoading) return <LoadingState />;
  if (projectsError) return <ErrorState />;
  if (!projectId)
    return (
      <section aria-labelledby="fmp-title">
        <h1 id="fmp-title">{t("title")}</h1>
        <EmptyState>{t("empty.noSite")}</EmptyState>
      </section>
    );
  return <ProjectFmp projectId={projectId} />;
}

function siteName(site: Site, locale: string) {
  return localized(site.name, locale, site.shortName);
}

export function ProjectFmp({ projectId }: { projectId: string }) {
  const t = useTranslations("fmp");
  const locale = useLocale();
  const { user } = useSession();
  const sites = useSites(projectId);
  const siteParam = useUrlParam("site");
  const [preset, setPreset] = useState<PeriodPreset>("last30");
  const provisional = useProvisionalCollector();
  const summary = useQuery({ queryKey: ["dash", "site-summary", projectId], queryFn: ({ signal }) => fetchSiteSummary(projectId, signal) });
  const canAdmin = can(user, "form:map", { id: projectId, countryId: user.countryId });

  const list = sites.data ?? [];
  const site = list.find((s) => s.id === siteParam.value) ?? list[0];

  if (sites.isPending) return <LoadingState />;
  if (sites.isError) return <ErrorState message={t("error")} onRetry={() => void sites.refetch()} />;
  if (!site)
    return (
      <section aria-labelledby="fmp-title">
        <h1 id="fmp-title">{t("title")}</h1>
        <EmptyState action={canAdmin ? <a href="/admin">{t("empty.configure")}</a> : null}>{t("empty.noSite")}</EmptyState>
      </section>
    );

  const s = summary.data;
  return (
    <section aria-labelledby="fmp-title" className="dsb-page">
      <DataStateBanner share={provisional.known ? provisional.max : null} />
      <div className="dsb-pagehead">
        <div>
          <h1 id="fmp-title">{t("title")}</h1>
          {s ? (
            <p className="small">
              {t("subtitle", {
                zone: s.zone ? localized(s.zone, locale) : "-",
                count: s.activeSites,
                enumerators: s.enumeratorCount ?? 0,
                supervisors: s.supervisorCount ?? 0,
              })}
            </p>
          ) : null}
        </div>
        <div className="dsb-toolbar">
          <PeriodPicker value={preset} onChange={setPreset} />
        </div>
      </div>

      <div className="dsb-chips" role="group" aria-label={t("selector.aria")}>
        {list.length > 6 ? (
          <SelectField label={t("selector.aria")} value={site.id} onChange={(e) => siteParam.set(e.target.value)}>
            {list.map((x) => (
              <option key={x.id} value={x.id}>
                {siteName(x, locale)}
              </option>
            ))}
          </SelectField>
        ) : (
          list.map((x) => (
            <button
              key={x.id}
              type="button"
              className="dsb-chip"
              aria-pressed={x.id === site.id}
              onClick={() => siteParam.set(x.id)}
            >
              {x.shortName}
            </button>
          ))
        )}
      </div>

      <DashboardProvider projectId={projectId} filters={{}} reportState={provisional.report}>
        <SiteDetail key={site.id} projectId={projectId} site={site} preset={preset} report={provisional.report} canAdmin={canAdmin} />
      </DashboardProvider>
    </section>
  );
}

function SiteDetail({
  projectId,
  site,
  preset,
  report,
  canAdmin,
}: {
  projectId: string;
  site: Site;
  preset: PeriodPreset;
  report: (id: string, share: number | null) => void;
  canAdmin: boolean;
}) {
  const t = useTranslations("fmp");
  const tc = useTranslations("common");
  const locale = useLocale();
  const format = useFormatter();
  const period = usePeriodDates(preset);
  const [showTable, setShowTable] = useState(false);
  const name = siteName(site, locale);
  const spec = (extra: Partial<QuerySpec> = {}): QuerySpec => ({
    projectId,
    siteIds: [site.id],
    from: period.from,
    to: period.to,
    ...extra,
  });
  const key = (k: string) => ["dash", "fmp", site.id, preset, k];

  const kpis = useQuery({ queryKey: key("kpis"), queryFn: ({ signal }) => fetchSiteKpis(site.id, period, signal) });
  const flow = useQuery({ queryKey: key("flow"), queryFn: ({ signal }) => fetchFlowSeries(site.id, period, signal) });
  const meta = useQuery({ queryKey: ["dash", "fmp", site.id, "meta"], queryFn: ({ signal }) => fetchSiteMeta(site.id, signal) });
  const origins = useQuery({ queryKey: key("origins"), queryFn: ({ signal }) => fetchSiteOrigins(site.id, period, signal) });
  const destinations = useQuery({ queryKey: key("destinations"), queryFn: ({ signal }) => fetchSiteDestinations(site.id, period, signal) });
  const profile = useQuery({ queryKey: key("profile"), queryFn: ({ signal }) => fetchSiteProfile(site.id, period, signal) });

  const num = (n: number | null | undefined) => (n === null || n === undefined ? "-" : format.number(n));

  return (
    <>
      <QueryFrame
        id="fmp-kpis"
        title={t("kpi.title", { site: name })}
        query={kpis}
        report={report}
        spec={spec({ groupBy: "none" })}
        errorMessage={t("error")}
        headingLevel={2}
      >
        {(k) => (
          <div className="dsb-kpis dsb-kpis-4">
            <KpiCard label={t("kpi.dailyAvg")} value={num(k.dailyAverageObserved)} />
            <KpiCard label={t("kpi.entries")} value={num(k.entriesTotal)} />
            <KpiCard label={t("kpi.exits")} value={num(k.exitsTotal)} />
            <KpiCard
              label={t("kpi.entriesShare")}
              value={k.entriesShare === null ? "-" : format.number(k.entriesShare / 100, { style: "percent", maximumFractionDigits: 0 })}
            />
          </div>
        )}
      </QueryFrame>

      <div className="dsb-two">
        <QueryFrame
          id="fmp-flow"
          title={t("flow.title", { site: name })}
          query={flow}
          report={report}
          spec={spec({ groupBy: "time", step: "day" })}
          errorMessage={t("error")}
          emptyMessage={t("empty.noData")}
          isEmpty={(d) => d.series.every((s) => s.points.every((p) => p.y === null))}
          tableToggle={{ showTable, onToggle: () => setShowTable((v) => !v) }}
          headingLevel={2}
        >
          {(d) => (
            <ChartBody
              kind="timeSeries"
              result={{ asOf: d.asOf, provisionalShare: d.provisionalShare, series: d.series }}
              showTable={showTable}
              caption={t("flow.title", { site: name })}
            />
          )}
        </QueryFrame>

        <WidgetFrame
          id="fmp-about"
          title={t("about.title")}
          status={meta.isPending ? "loading" : meta.isError ? "error" : "ready"}
          errorMessage={t("error")}
          onRetry={() => void meta.refetch()}
          headingLevel={2}
        >
          {meta.data ? <SiteAbout meta={meta.data} canAdmin={canAdmin} /> : null}
        </WidgetFrame>
      </div>

      <div className="dsb-three">
        <ShareFrame id="fmp-origin" title={t("origin.title")} col={t("origin.col")} query={origins} report={report} spec={spec({ groupBy: "adminUnit" })} />
        <ShareFrame id="fmp-destination" title={t("destination.title")} col={t("destination.col")} query={destinations} report={report} spec={spec({ groupBy: "adminUnit" })} />
        <QueryFrame
          id="fmp-profile"
          title={t("profile.title")}
          query={profile}
          report={report}
          spec={spec({ groupBy: "field" })}
          errorMessage={t("error")}
          emptyMessage={t("empty.noInterviews")}
          isEmpty={(d) => d.base === 0}
          headingLevel={2}
        >
          {(p) => {
            const status = sampleStatus(p.base, p.minCount);
            const min = p.minCount ?? DEFAULT_MIN_COUNT;
            if (status === "suppressed") return <p className="small">{tc("empty")} (&lt; {min})</p>;
            const dir = p.directionShare;
            return (
              <div className="dsb-profile">
                {status === "low" ? <p className="tiny dsb-low">{t("lowSample", { count: p.base })}</p> : null}
                {dir ? (
                  <div className="dsb-profile-dir">
                    <MiniDonut
                      percent={dir.entries}
                      centre={`${dir.entries} %`}
                      label={t("profile.directionAria", { entries: dir.entries, exits: dir.exits })}
                    />
                    <p className="small">{t("profile.directionAria", { entries: dir.entries, exits: dir.exits })}</p>
                  </div>
                ) : null}
                {p.femaleShareByAgeBand.map((band) => (
                  <div key={band.key}>
                    <p className="small">{localized(band.label, locale)}</p>
                    <SplitBar
                      female={band.female}
                      male={band.male}
                      label={t("profile.splitAria", { female: band.female, male: band.male })}
                    />
                  </div>
                ))}
                <h3>{t("profile.transport")}</h3>
                <BarRows
                  items={p.transportModes.map((m) => ({
                    key: m.key,
                    label: localized(m.label, locale),
                    valueText: m.suppressed || m.share === null ? `< ${min}` : `${m.share} %`,
                    fill: m.share ?? 0,
                  }))}
                />
              </div>
            );
          }}
        </QueryFrame>
      </div>
    </>
  );
}

function SiteAbout({ meta, canAdmin }: { meta: SiteMeta; canAdmin: boolean }) {
  const t = useTranslations("fmp");
  const locale = useLocale();
  const format = useFormatter();
  const hours = hoursSince(meta.lastSubmissionAt);
  const silent = hours !== null && meta.silentAfterHours !== undefined && hours >= meta.silentAfterHours;
  return (
    <div>
      {meta.description ? <p>{localized(meta.description, locale)}</p> : null}
      <dl className="dsb-kv">
        <dt>{t("about.form")}</dt>
        <dd>{meta.forms.map((f) => `${localized(f.name, locale)}${f.version ? ` ${f.version}` : ""}`).join(" · ") || "-"}</dd>
        <dt>{t("about.schedule")}</dt>
        <dd>{meta.collectionSchedule ? localized(meta.collectionSchedule, locale) : "-"}</dd>
        <dt>{t("about.lastSubmission")}</dt>
        <dd data-warn={silent || undefined}>
          {meta.lastSubmissionAt ? (
            <>
              {silent ? <span aria-hidden="true">▲ </span> : null}
              {format.dateTime(new Date(meta.lastSubmissionAt), { dateStyle: "short", timeStyle: "short" })}
              {hours !== null ? ` - ${t("about.lastSubmissionAgo", { duration: `${hours} h` })}` : ""}
            </>
          ) : (
            "-"
          )}
        </dd>
        <dt>{t("about.geocoding")}</dt>
        <dd data-warn={meta.unresolvedLabelCount > 0 || undefined}>
          {meta.unresolvedLabelCount > 0 ? (
            <>
              <span aria-hidden="true">▲ </span>
              {t("about.geocodingTodo", { count: meta.unresolvedLabelCount })}
              {canAdmin ? (
                <>
                  {" "}
                  <a href="/admin">{t("about.resolve")}</a>
                </>
              ) : null}
            </>
          ) : (
            <>
              <span aria-hidden="true">✓ </span>
              {t("about.geocodingOk")}
            </>
          )}
        </dd>
      </dl>
      <a href="/">{t("about.seeOnMap")}</a>
    </div>
  );
}
function ShareFrame({
  id,
  title,
  col,
  query,
  report,
  spec,
}: {
  id: string;
  title: string;
  col: string;
  query: UseQueryResult<ShareTable>;
  report: (id: string, share: number | null) => void;
  spec: QuerySpec;
}) {
  const t = useTranslations("fmp");
  const locale = useLocale();
  const format = useFormatter();
  return (
    <QueryFrame
      id={id}
      title={title}
      query={query}
      report={report}
      spec={spec}
      errorMessage={t("error")}
      emptyMessage={t("empty.noInterviews")}
      isEmpty={(d) => d.rows.length === 0}
      headingLevel={2}
    >
      {(d) => {
        const min = d.minCount ?? DEFAULT_MIN_COUNT;
        const status = sampleStatus(d.base, min);
        return (
          <>
            <p className="tiny">{t("base", { count: d.base })}</p>
            {status === "low" ? <p className="tiny dsb-low">{t("lowSample", { count: d.base })}</p> : null}
            <div className="ui-tablewrap dsb-scroll" tabIndex={0} role="region" aria-label={title}>
              <table className="ui-table">
                <caption className="sr-only">{title}</caption>
                <thead>
                  <tr>
                    <th scope="col">{col}</th>
                    <th scope="col" className="num">
                      {t("table.count")}
                    </th>
                    <th scope="col" className="num">
                      {t("table.share")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {d.rows.map((r) => (
                    <tr key={r.key}>
                      <th scope="row">{localized(r.label, locale)}</th>
                      <td className="num">{r.suppressed || r.count === null ? `< ${min}` : format.number(r.count)}</td>
                      <td className="num">{r.suppressed || r.share === null ? "-" : `${r.share} %`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        );
      }}
    </QueryFrame>
  );
}
