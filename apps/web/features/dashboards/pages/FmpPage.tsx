"use client";

import "../styles/dashboards.css";
import "../styles/fmp.css";
import Link from "next/link";
import { useEffect, useMemo } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { can } from "@mdp/shared";
import { useSession } from "@/features/shell/auth/SessionProvider";
import { useDemoMode } from "@/features/shell/context/DemoModeContext";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { DataStateBanner } from "@/features/shell/components/DataStateBanner";
import { NoProjectState } from "@/features/shell/components/NoProjectState";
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
import { FlowChart } from "../charts/FlowChart";
import { usePeriodDates } from "../filters/PeriodPicker";
import { roundScope, type PeriodScope } from "../lib/filters";
import { FlowsTabs } from "../ui/FlowsTabs";
import { essentialStrip } from "../lib/arrange";
import { KpiStrip, NationalPanel, ProfileBlock } from "../widgets/blocks";
import { DefaultBlocks } from "./DefaultBlocks";
import { ScreenFilters } from "@/features/shell/context/FilterSlotContext";
import { RoundScopeNote } from "../ui/RoundScopeNote";
import type { RoundSummary } from "@/features/shell/lib/context-api";
import { DEFAULT_MIN_COUNT, largestRemainder, minutesSince, sampleStatus } from "../lib/format";
import { useProvisionalCollector } from "../lib/context";
import { localized } from "../lib/localized";
import { parseZone } from "../lib/zone";
import { useUrlParam } from "../lib/url-state";
import { useRefetchOnLocaleChange } from "../lib/locale-refresh";
import type { PeriodPreset, QuerySpec, ShareTable, Site, SiteKpis, SiteMeta, SiteProfile } from "../types";
import { BarRows, SeriesTable } from "../ui/primitives";
import { QueryFrame } from "../ui/QueryFrame";
import { WidgetFrame } from "../ui/WidgetFrame";
import { DashboardProvider } from "../lib/context";
import { WarningGlyph } from "@/features/shell/ui/Glyph";

/** Route entry: project in focus comes from the shell context. */
export function FmpPage() {
  const t = useTranslations("fmp");
  const { projectId, projectsLoading, projectsError, projectsFailure, refetchProjects, rounds, roundId } = useProjectContext();
  if (projectsLoading) return <LoadingState />;
  if (projectsError) return <ErrorState message={t("error")} error={projectsFailure} onRetry={refetchProjects} />;
  if (!projectId)
    return (
      <section aria-labelledby="fmp-title">
        <h1 id="fmp-title">{t("title")}</h1>
        <NoProjectState />
      </section>
    );
  return <ProjectFmp projectId={projectId} round={rounds.find((r) => r.id === roundId) ?? null} />;
}

const PRESETS: PeriodPreset[] = ["last7", "last30", "last90", "last365", "all"];

function siteName(site: Site, locale: string) {
  return localized(site.name, locale, site.shortName);
}

export function ProjectFmp({ projectId, round = null }: { projectId: string; round?: RoundSummary | null }) {
  const tm = useTranslations("dsb.ref.summary");
  const scope = useMemo(() => roundScope(round), [round]);
  const t = useTranslations("fmp");
  const locale = useLocale();
  const { user } = useSession();
  useRefetchOnLocaleChange();
  const sites = useSites(projectId);
  const siteParam = useUrlParam("site");
  const periodParam = useUrlParam("period");
  const preset: PeriodPreset = PRESETS.includes(periodParam.value as PeriodPreset) ? (periodParam.value as PeriodPreset) : "all";
  const provisional = useProvisionalCollector();
  const zoneLabel = (text: string | null) => {
    const z = parseZone(text);
    return z?.hub && z.region ? t("zone", { hub: z.hub, region: z.region }) : (z?.text ?? "-");
  };
  const summary = useQuery({ queryKey: ["dash", "site-summary", projectId], queryFn: ({ signal }) => fetchSiteSummary(projectId, signal) });
  const canAdmin = can(user, "form:map", { id: projectId, countryId: user.countryId });

  const list = sites.data ?? [];
  const site = list.find((s) => s.id === siteParam.value) ?? list[0];

  if (sites.isPending) return <LoadingState />;
  if (sites.isError) return <ErrorState message={t("error")} error={sites.error} onRetry={() => void sites.refetch()} />;
  if (!site)
    return (
      <section aria-labelledby="fmp-title">
        <h1 id="fmp-title">{t("title")}</h1>
        <EmptyState action={canAdmin ? <Link href="/admin/geo">{t("empty.configure")}</Link> : null}>{t("empty.noSite")}</EmptyState>
      </section>
    );

  const s = summary.data;
  return (
    <section aria-labelledby="fmp-title" className="dsb-page fmp">
      <DataStateBanner share={provisional.known ? provisional.max : null} upTo={provisional.known > 1} />
      <FlowsTabs />
      <div className="dsb-pagehead">
        <div>
          <h1 id="fmp-title">{t("title")}</h1>
          {s ? (
            <p className="small">
              {t("subtitle", {
                zone: zoneLabel(s.zone ? localized(s.zone, locale) : null),
                count: s.activeSites,
                enumerators: s.enumeratorCount ?? 0,
                supervisors: s.supervisorCount ?? 0,
              })}
            </p>
          ) : null}
          <ScreenFilters />
          <RoundScopeNote round={round} />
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
      </div>

      <DashboardProvider projectId={projectId} filters={{}} reportState={provisional.report}>
        <SiteDetail key={site.id} projectId={projectId} site={site} preset={preset} scope={scope} report={provisional.report} canAdmin={canAdmin} />
      </DashboardProvider>

      {/* Project-wide blocks formerly on the dashboard: other key figures, origins of the flows, traveller profile. */}
      <DefaultBlocks projectId={projectId} round={round}>
        {(a, indicators) => {
          const kept = essentialStrip(a, indicators);
          const others = { ...a, strip: a.strip.filter((w) => !kept.includes(w)) };
          const hasProfile = Boolean(a.direction ?? a.demographic ?? a.transport);
          if (others.strip.length === 0 && !a.day && !a.origin && !hasProfile) return null;
          return (
            <section className="fmp-project" aria-labelledby="fmp-project-title">
              <h2 id="fmp-project-title">{tm("movedTitle")}</h2>
              {others.strip.length > 0 ? <KpiStrip a={others} reference={a.strip} /> : null}
              <div className="dsb-ref-pair">
                {a.day ?? a.origin ? <NationalPanel a={a} /> : null}
                {hasProfile ? <ProfileBlock a={a} /> : null}
              </div>
            </section>
          );
        }}
      </DefaultBlocks>
    </section>
  );
}

function SiteDetail({
  projectId,
  site,
  preset,
  scope,
  report,
  canAdmin,
}: {
  projectId: string;
  site: Site;
  preset: PeriodPreset;
  /** Dates of the round in focus: they replace the period of the screen. */
  scope: PeriodScope | null;
  report: (id: string, share: number | null) => void;
  canAdmin: boolean;
}) {
  const t = useTranslations("fmp");
  const locale = useLocale();
  const presetPeriod = usePeriodDates(preset);
  const period = useMemo(() => (scope ? { ...presetPeriod, from: scope.from, to: scope.to } : presetPeriod), [presetPeriod, scope]);
  const name = siteName(site, locale);
  const spec = (extra: Partial<QuerySpec> = {}): QuerySpec => ({
    projectId,
    siteIds: [site.id],
    from: period.from,
    to: period.to,
    ...extra,
  });
  const key = (k: string) => ["dash", "fmp", site.id, preset, scope?.from ?? null, scope?.to ?? null, k];

  const kpis = useQuery({ queryKey: key("kpis"), queryFn: ({ signal }) => fetchSiteKpis(site.id, period, signal) });
  const flow = useQuery({ queryKey: key("flow"), queryFn: ({ signal }) => fetchFlowSeries(site.id, period, signal) });
  const meta = useQuery({ queryKey: ["dash", "fmp", site.id, "meta"], queryFn: ({ signal }) => fetchSiteMeta(site.id, signal) });
  const origins = useQuery({ queryKey: key("origins"), queryFn: ({ signal }) => fetchSiteOrigins(site.id, period, signal) });
  const destinations = useQuery({ queryKey: key("destinations"), queryFn: ({ signal }) => fetchSiteDestinations(site.id, period, signal) });
  const profile = useQuery({ queryKey: key("profile"), queryFn: ({ signal }) => fetchSiteProfile(site.id, period, signal) });

  return (
    <>
      <KpiRow query={kpis} title={t("kpi.title", { site: name })} report={report} />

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
          headingLevel={2}
          bare
        >
          {(d) => (
            <>
              <ul className="fmp-legend" aria-hidden="true">
                {d.series.slice(0, 2).map((s, i) => (
                  <li key={s.key}>
                    <i style={{ background: i === 0 ? "var(--fmp-navy)" : "var(--fmp-sky)" }} />
                    {localized(s.label, locale, s.key)}
                  </li>
                ))}
              </ul>
              <FlowChart series={d.series} label={t("flow.title", { site: name })} />
              <div className="sr-only">
                <SeriesTable series={d.series} caption={t("flow.title", { site: name })} suppressedLabel="-" />
              </div>
            </>
          )}
        </QueryFrame>

        <WidgetFrame
          id="fmp-about"
          title={t("about.title")}
          status={meta.isPending ? "loading" : meta.isError ? "error" : "ready"}
          errorMessage={t("error")}
          onRetry={() => void meta.refetch()}
          headingLevel={2}
          bare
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
          bare
        >
          {(p) => <ProfileBody profile={p} />}
        </QueryFrame>
      </div>
    </>
  );
}

/** The four key figures, each in its own card (02 section 3). Timestamp and provisional share are written for assistive technologies. */
function KpiRow({
  query,
  title,
  report,
}: {
  query: UseQueryResult<SiteKpis>;
  title: string;
  report: (id: string, share: number | null) => void;
}) {
  const t = useTranslations("fmp");
  const tc = useTranslations("common");
  const format = useFormatter();
  const k = query.data;
  const share = k ? k.provisionalShare : null;
  useEffect(() => {
    report("fmp-kpis", share);
    return () => report("fmp-kpis", null);
  }, [report, share]);

  const num = (n: number | null | undefined) => (n === null || n === undefined ? "-" : format.number(n));
  const cards: [string, string][] = k
    ? [
        [t("kpi.dailyAvg"), num(k.dailyAverageObserved)],
        [t("kpi.entries"), num(k.entriesTotal)],
        [t("kpi.exits"), num(k.exitsTotal)],
        [
          t("kpi.entriesShare"),
          k.entriesShare === null ? "-" : format.number(k.entriesShare / 100, { style: "percent", maximumFractionDigits: 0 }),
        ],
      ]
    : [];

  return (
    <section id="widget-fmp-kpis" data-widget-id="fmp-kpis" aria-labelledby="fmp-kpis-title" aria-busy={query.isPending}>
      <h2 id="fmp-kpis-title" className="sr-only">
        {title}
      </h2>
      {query.isPending ? (
        <div className="fmp-kpis" role="status" aria-live="polite">
          <span className="sr-only">{tc("loading")}</span>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="fmp-kpi">
              <div className="ui-skeleton" style={{ height: 54 }} />
            </div>
          ))}
        </div>
      ) : !k ? (
        <ErrorState message={t("error")} error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <div className="fmp-kpis">
            {cards.map(([label, value]) => (
              <div key={label} className="fmp-kpi" role="group" aria-label={label}>
                <div className="fmp-kpi-label">{label}</div>
                <div className="fmp-kpi-value num">{value}</div>
              </div>
            ))}
          </div>
          <p className="sr-only">
            {tc("lastUpdate", { date: format.dateTime(new Date(k.asOf), { dateStyle: "short", timeStyle: "short" }) })}
            {" · "}
            {tc("provisionalShare", { percent: format.number(k.provisionalShare, { style: "percent" }) })}
          </p>
        </>
      )}
    </section>
  );
}

/** Direction ring, female and male split per age band, transport modes. */
function ProfileBody({ profile: p }: { profile: SiteProfile }) {
  const t = useTranslations("fmp");
  const tc = useTranslations("common");
  const locale = useLocale();
  const status = sampleStatus(p.base, p.minCount);
  const min = p.minCount ?? DEFAULT_MIN_COUNT;
  if (status === "suppressed") return <p className="small">{tc("empty")} (&lt; {min})</p>;

  const dir = p.directionShare;
  const bands = p.femaleShareByAgeBand;
  const sex = p.sexShare && p.sexShare.base > 0 ? p.sexShare : null;

  return (
    <div className="fmp-profile">
      {status === "low" ? <p className="tiny dsb-low">{t("lowSample", { count: p.base })}</p> : null}
      {dir ? <DirectionDonut entries={dir.entries} exits={dir.exits} /> : null}
      {sex ? (
        <>
          <p className="fmp-cap">{t("profile.femaleMale")}</p>
          <Split female={sex.female} male={sex.male} />
        </>
      ) : null}
      {bands.map((band) => (
        <div key={band.key}>
          <p className="fmp-cap" style={{ marginTop: 8 }}>
            {localized(band.label, locale)}
          </p>
          <Split female={band.female} male={band.male} />
        </div>
      ))}
      {p.transportModes.length > 0 ? (
        <>
          <h3>{t("profile.transport")}</h3>
          <BarRows
            items={p.transportModes.map((m) => ({
              key: m.key,
              label: localized(m.label, locale),
              valueText: m.suppressed || m.share === null ? `< ${min}` : `${m.share} %`,
              fill: m.share ?? 0,
            }))}
          />
        </>
      ) : null}
    </div>
  );
}

function DirectionDonut({ entries, exits }: { entries: number; exits: number }) {
  const t = useTranslations("fmp");
  const r = 34;
  const c = 2 * Math.PI * r;
  const parts = [
    { key: "entries", label: t("profile.entries"), share: entries, colour: "var(--fmp-navy)" },
    { key: "exits", label: t("profile.exits"), share: exits, colour: "var(--fmp-sky)" },
  ];
  let offset = 0;
  return (
    <div className="fmp-dir">
      <svg viewBox="0 0 84 84" role="img" aria-label={t("profile.directionAria", { entries, exits })}>
        {parts.map((x) => {
          const len = (c * x.share) / 100;
          const el = (
            <circle
              key={x.key}
              cx="42"
              cy="42"
              r={r}
              fill="none"
              stroke={x.colour}
              strokeWidth="12"
              strokeDasharray={`${len.toFixed(1)} ${(c - len).toFixed(1)}`}
              strokeDashoffset={(-offset).toFixed(1)}
              transform="rotate(-90 42 42)"
            />
          );
          offset += len;
          return el;
        })}
      </svg>
      <ul>
        {parts.map((x) => (
          <li key={x.key}>
            <i style={{ background: x.colour }} aria-hidden="true" />
            {x.label} <b>{x.share} %</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Split({ female, male }: { female: number; male: number }) {
  const t = useTranslations("fmp");
  const [f, m] = largestRemainder([female, male]) as [number, number];
  return (
    <div className="fmp-split" role="img" aria-label={t("profile.splitAria", { female: f, male: m })}>
      <i className="fmp-split-f" style={{ width: `${f}%` }}>
        {f > 8 ? `${f} %` : ""}
      </i>
      <i className="fmp-split-m" style={{ width: `${m}%` }}>
        {m > 8 ? `${m} %` : ""}
      </i>
    </div>
  );
}

/** Duration since a date in the interface language ("6 min", "3 h", "2 j" / "2 days"), completed by the translated "il y a {duration}". */
function ago(iso: string | null | undefined, locale: string): string | null {
  const minutes = minutesSince(iso);
  if (minutes === null) return null;
  const [value, unit]: [number, "minute" | "hour" | "day"] =
    minutes < 60 ? [Math.max(1, minutes), "minute"] : minutes < 60 * 48 ? [Math.floor(minutes / 60), "hour"] : [Math.floor(minutes / 1440), "day"];
  return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(value);
}

function SiteAbout({ meta, canAdmin }: { meta: SiteMeta; canAdmin: boolean }) {
  const t = useTranslations("fmp");
  const locale = useLocale();
  const format = useFormatter();
  // Synthetic data is never presented as live collection: absolute date and a demo mention instead of "6 min ago".
  const demo = useDemoMode();
  const minutes = demo ? null : minutesSince(meta.lastSubmissionAt);
  const silent = minutes !== null && meta.silentAfterHours !== undefined && minutes >= meta.silentAfterHours * 60;
  const duration = demo ? null : ago(meta.lastSubmissionAt, locale);
  return (
    <div className="fmp-about">
      {meta.description ? <p>{localized(meta.description, locale)}</p> : null}
      <dl className="fmp-kv">
        <dt>{t("about.form")}</dt>
        <dd>{meta.forms.map((f) => `${localized(f.name, locale)}${f.version ? ` ${f.version}` : ""}`).join(" · ") || "-"}</dd>
        <dt>{t("about.schedule")}</dt>
        <dd>{meta.collectionSchedule ? localized(meta.collectionSchedule, locale) : "-"}</dd>
        <dt>{t("about.lastSubmission")}</dt>
        <dd className={silent ? "fmp-ko" : duration ? "fmp-ok" : undefined}>
          {duration ? (
            <>
              {silent ? (
                <>
                  <WarningGlyph size={12} />{" "}
                </>
              ) : null}
              {t("about.lastSubmissionAgo", { duration })}
            </>
          ) : demo && meta.lastSubmissionAt ? (
            t("about.lastSubmissionDemo", { date: format.dateTime(new Date(meta.lastSubmissionAt), { dateStyle: "short" }) })
          ) : (
            "-"
          )}
        </dd>
        <dt>{t("about.geocoding")}</dt>
        <dd className={meta.unresolvedLabelCount > 0 ? "fmp-ko" : "fmp-ok"}>
          {meta.unresolvedLabelCount > 0 ? (
            <>
              <WarningGlyph size={12} />{" "}
              {t("about.geocodingTodo", { count: meta.unresolvedLabelCount })}
              {canAdmin ? (
                <>
                  {" "}
                  <a href="/admin">{t("about.resolve")}</a>
                </>
              ) : null}
            </>
          ) : (
            t("about.geocodingOk")
          )}
        </dd>
      </dl>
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
      bare
    >
      {(d) => {
        const min = d.minCount ?? DEFAULT_MIN_COUNT;
        const status = sampleStatus(d.base, min);
        return (
          <>
            <div className="fmp-tw" tabIndex={0} role="region" aria-label={title}>
              <table className="fmp-table">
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
            <p className="sr-only">{t("base", { count: d.base })}</p>
            {status === "low" ? <p className="fmp-note dsb-low">{t("lowSample", { count: d.base })}</p> : null}
          </>
        );
      }}
    </QueryFrame>
  );
}
