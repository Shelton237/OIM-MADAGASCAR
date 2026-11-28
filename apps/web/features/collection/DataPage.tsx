"use client";

import { LogSourceLabel } from "@/features/admin/kobo/LogSourceLabel";
import Link from "next/link";
import { useId, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { useDateTime } from "@/features/admin/common";
import { CONNECTOR_TONE, connectorStatus, fetchConnector, fetchQuarantine, fetchRuns } from "@/features/admin/kobo/api";
import { fetchForms } from "@/features/dashboards/api/endpoints";
import { mapWindow, roundScope } from "@/features/dashboards/lib/filters";
import { localized } from "@/features/dashboards/lib/localized";
import { useCan, useSession } from "@/features/shell/auth/SessionProvider";
import { DefaultBlocks } from "@/features/dashboards/pages/DefaultBlocks";
import { RoundScopeNote } from "@/features/dashboards/ui/RoundScopeNote";
import { QualityBlock } from "@/features/dashboards/widgets/blocks";
import { ScreenFilters } from "@/features/shell/context/FilterSlotContext";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { canAnyOf } from "@/features/shell/lib/access";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { StatusTag } from "@/features/shell/ui/Tags";
import { Tabs } from "@/features/shell/ui/Tabs";
import { fetchSubmissions } from "./api";
import { DataIcon } from "./icons";
import { SubmissionsPanel } from "./SubmissionsPanel";
import "@/features/dashboards/styles/dashboards.css";
import "./data.css";

type DataTab = "submissions" | "forms";

/**
 * Data and collection (reference mock-up 07): what was received for the project in focus, what needs attention, and
 * the state of the KoBo chain. Every block reads the API of the screen it links to and is shown only to users who may
 * read it; a figure that cannot be read is shown as unavailable, never as zero.
 */
export function DataPage() {
  const t = useTranslations("data");
  const tk = useTranslations("adm.kobo");
  const locale = useLocale();
  const dt = useDateTime();
  const periodId = useId();
  const { user } = useSession();
  const { project, projectId, projectsLoading, projectsError, projectsFailure, refetchProjects, rounds, roundId } = useProjectContext();
  const round = rounds.find((r) => r.id === roundId) ?? null;
  const scope = useMemo(() => roundScope(round), [round]);
  const canConnector = useCan("connector:manage");
  const canForms = canAnyOf(user, ["form:map"]);
  const canGeo = canAnyOf(user, ["connector:manage", "form:map"]);
  // `data:read` is granted per project: asked without a project it is refused to everyone but an administrator.
  const canValidate = canAnyOf(user, ["data:read"]);
  const canJournal = canForms || canConnector;
  const [tab, setTab] = useState<DataTab>("submissions");
  // Period of the screen: both dates, inside the round in focus when there is one (same rule as the map screen).
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const invalid = Boolean(from && to && from > to);
  const window = useMemo(() => (from && to && !invalid ? mapWindow({ kind: "range", from, to }, scope) : scope), [from, to, invalid, scope]);

  const connector = useQuery({ queryKey: ["data", "connector"], queryFn: ({ signal }) => fetchConnector(signal), enabled: canConnector, retry: false });
  const unresolved = useQuery({ queryKey: ["data", "quarantine"], queryFn: ({ signal }) => fetchQuarantine("open", signal), enabled: canGeo, retry: false });
  const forms = useQuery({
    queryKey: ["data", "forms", projectId],
    queryFn: ({ signal }) => fetchForms(projectId as string, signal),
    enabled: Boolean(projectId),
    retry: false,
  });
  const runs = useQuery({ queryKey: ["data", "runs"], queryFn: ({ signal }) => fetchRuns(false, 8, 0, signal), enabled: canJournal, retry: false });
  const failures = useQuery({ queryKey: ["data", "failures"], queryFn: ({ signal }) => fetchRuns(true, 1, 0, signal), enabled: canJournal, retry: false });
  // Figures of the tiles: the project and the period, whatever the filters of the list below.
  const summary = useQuery({
    queryKey: ["data", "summary", projectId, window?.from ?? null, window?.to ?? null],
    queryFn: ({ signal }) => fetchSubmissions({ projectId: projectId as string, from: window?.from, to: window?.to, limit: 1, offset: 0 }, signal),
    enabled: Boolean(projectId),
    retry: false,
  });

  if (projectsLoading) return <LoadingState />;
  if (projectsError) return <ErrorState error={projectsFailure} onRetry={refetchProjects} />;
  const c = connector.data;
  const status = c ? connectorStatus(c) : null;
  const unknown = t("unknown");
  const sum = summary.data?.summary;
  const figure = (value: number | undefined) => (value !== undefined ? value : summary.isError || !projectId ? unknown : "…");

  return (
    <div className="data">
      <div className="data-head">
        <h1>{t("title")}</h1>
        <p className="small">{project ? t("subtitle", { project: project.name }) : t("noProject")}</p>
      </div>

      <div className="data-filterbar">
        <ScreenFilters />
        <fieldset className="data-period">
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
        {canConnector && c && status ? (
          <div className="data-conn">
            <StatusTag tone={CONNECTOR_TONE[status]}>{t("conn.label", { status: tk(`status.${status}`) })}</StatusTag>
            <span className="small">{t("conn.lastSync", { date: dt(c.lastCatchupAt) })}</span>
          </div>
        ) : null}
      </div>
      <RoundScopeNote round={round} />
      {invalid || from || to ? (
        <p className="small" role={invalid ? "alert" : "status"}>
          {invalid ? t("period.invalid") : from && to ? t("period.applied") : t("period.partial")}
        </p>
      ) : null}

      <ul className="data-tiles">
        <li data-tone="brand">
          <span className="data-tile-ico">
            <DataIcon name="layers" size={26} />
          </span>
          <span className="data-tile-text">
            <span className="data-tile-label">{t("tiles.received")}</span>
            <b className="data-tile-value">{figure(sum?.total)}</b>
          </span>
        </li>
        <li data-tone="warning">
          <span className="data-tile-ico">
            <DataIcon name="search" size={26} />
          </span>
          <span className="data-tile-text">
            <span className="data-tile-label">{t("tiles.attention")}</span>
            <b className="data-tile-value">{figure(sum?.attention)}</b>
          </span>
        </li>
        <li data-tone="danger">
          <span className="data-tile-ico">
            <DataIcon name="pin" size={26} />
          </span>
          <span className="data-tile-text">
            <span className="data-tile-label">{t("tiles.unresolved")}</span>
            <b className="data-tile-value">{figure(sum?.unresolvedPlaces)}</b>
          </span>
        </li>
        <li data-tone="success">
          <span className="data-tile-ico">
            <DataIcon name="sync" size={26} />
          </span>
          <span className="data-tile-text">
            <span className="data-tile-label">{t("tiles.lastReceived")}</span>
            <b className="data-tile-value data-date">{sum ? dt(sum.lastSubmittedAt) : summary.isError || !projectId ? unknown : "…"}</b>
          </span>
        </li>
      </ul>

      <div className="data-grid">
        <div className="data-main">
          <div className="ui-card data-tabs">
            <Tabs<DataTab>
              label={t("tabs.label")}
              value={tab}
              onChange={setTab}
              tabs={[
                {
                  id: "submissions",
                  label: (
                    <>
                      <DataIcon name="table" size={20} />
                      {t("tabs.submissions")}
                    </>
                  ),
                },
                {
                  id: "forms",
                  label: (
                    <>
                      <DataIcon name="layers" size={20} />
                      {t("tabs.forms")}
                    </>
                  ),
                },
              ]}
            >
              {tab === "submissions" ? (
                projectId ? (
                  <SubmissionsPanel key={projectId} projectId={projectId} window={window} canJournal={canJournal} canGeo={canGeo} canValidate={canValidate} />
                ) : (
                  <EmptyState>{t("noProject")}</EmptyState>
                )
              ) : (
                <section aria-labelledby="data-forms">
                  <div className="data-block-head">
                    <h2 id="data-forms">{t("forms.title")}</h2>
                    {canForms ? <Link href="/admin/forms">{t("forms.manage")}</Link> : null}
                  </div>
                  {!projectId ? (
                    <EmptyState>{t("noProject")}</EmptyState>
                  ) : forms.isPending ? (
                    <LoadingState rows={2} />
                  ) : forms.isError ? (
                    <ErrorState error={forms.error} onRetry={() => forms.refetch()} />
                  ) : forms.data.length === 0 ? (
                    <p className="small">{t("forms.none")}</p>
                  ) : (
                    <div className="ui-tablewrap">
                      <table className="ui-table">
                        <caption className="sr-only">{t("forms.title")}</caption>
                        <thead>
                          <tr>
                            <th scope="col">{t("forms.name")}</th>
                            <th scope="col">{t("forms.id")}</th>
                            <th scope="col">{t("forms.version")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {forms.data.map((f) => (
                            <tr key={f.id}>
                              <th scope="row">{localized(f.name, locale, f.id)}</th>
                              <td>
                                <code>{f.id}</code>
                              </td>
                              <td>{f.version ?? "-"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              )}
            </Tabs>
          </div>

          {canForms || canConnector ? (
            <section className="ui-card data-journal" id="data-journal" aria-labelledby="data-runs">
              <div className="data-block-head">
                <h2 id="data-runs">{t("runs.title")}</h2>
                {canConnector ? <Link href="/admin/kobo">{t("runs.all")}</Link> : null}
              </div>
              <p className="small">
                {t("runs.note")}{" "}
                {failures.isSuccess ? <StatusTag tone={failures.data.total > 0 ? "danger" : "success"}>{t("runs.failures", { count: failures.data.total })}</StatusTag> : null}
              </p>
              {runs.isPending ? (
                <LoadingState rows={3} />
              ) : runs.isError ? (
                <ErrorState error={runs.error} onRetry={() => runs.refetch()} />
              ) : runs.data.items.length === 0 ? (
                <p className="small">{t("runs.none")}</p>
              ) : (
                <div className="ui-tablewrap">
                  <table className="ui-table">
                    <caption className="sr-only">{t("runs.title")}</caption>
                    <thead>
                      <tr>
                        <th scope="col">{tk("col.when")}</th>
                        <th scope="col">{tk("col.form")}</th>
                        <th scope="col">{tk("col.source")}</th>
                        <th scope="col">{tk("col.result")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {runs.data.items.map((r) => (
                        <tr key={r.id}>
                          <td>{dt(r.at)}</td>
                          <td>{r.form ?? "-"}</td>
                          <td>
                            <LogSourceLabel source={r.source} />
                          </td>
                          <td>
                            <StatusTag tone={r.result === "failure" ? "danger" : r.result === "success" ? "success" : r.result === "quarantined" || r.result === "alert" ? "warning" : "neutral"}>
                              {tk(`result.${r.result}`)}
                            </StatusTag>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          ) : null}
        </div>

        <section className="ui-card data-side" aria-labelledby="data-follow">
          <h2 id="data-follow">
            <DataIcon name="chart" size={22} />
            {t("follow.title")}
          </h2>
          <ul className="data-follow">
            <li>
              <span className="data-follow-ico" data-tone="brand">
                <DataIcon name="download" size={20} />
              </span>
              <div>
                <b>{t("follow.realtime")}</b>
                {canConnector && c ? <StatusTag tone={c.restServiceActive ? "success" : "warning"}>{t(c.restServiceActive ? "follow.realtimeOn" : "follow.realtimeOff")}</StatusTag> : null}
                <p className="small">{canConnector && c ? t("follow.realtimeText", { last: dt(c.lastWebhookAt) }) : t("follow.realtimeHelp")}</p>
              </div>
            </li>
            <li>
              <span className="data-follow-ico" data-tone="brand">
                <DataIcon name="sync" size={20} />
              </span>
              <div>
                <b>{t("follow.catchup")}</b>
                <p className="small">{canConnector && c ? t("follow.catchupText", { minutes: c.catchUpIntervalMin, last: dt(c.lastCatchupAt) }) : t("follow.catchupHelp")}</p>
              </div>
            </li>
            <li>
              <span className="data-follow-ico" data-tone="warning">
                <DataIcon name="alert" size={20} />
              </span>
              <div>
                <b>{t("follow.anomalies")}</b>
                {canGeo && unresolved.isSuccess ? (
                  <StatusTag tone={unresolved.data.total > 0 ? "warning" : "success"}>{t("follow.anomaliesCount", { count: unresolved.data.total })}</StatusTag>
                ) : null}
                <p className="small">{t("follow.anomaliesHelp")}</p>
              </div>
            </li>
          </ul>
          {canConnector && connector.isError ? <ErrorState error={connector.error} onRetry={() => connector.refetch()} /> : null}
          {canConnector ? null : <p className="small">{t("follow.restricted")}</p>}
          <ul className="data-links">
            {canConnector ? (
              <li>
                <Link href="/admin/kobo">
                  <DataIcon name="external" size={18} />
                  {t("follow.koboSettings")}
                </Link>
              </li>
            ) : null}
            {canGeo ? (
              <li>
                <Link href="/admin/geo">{t("follow.unresolved")}</Link>
              </li>
            ) : null}
            {canValidate ? (
              <li>
                <Link href="/validation" className="data-link-plain">
                  <DataIcon name="layers" size={18} />
                  {t("follow.lots")}
                </Link>
              </li>
            ) : null}
          </ul>
        </section>
      </div>

      {/* Data quality of the project, formerly on the dashboard: same indicators, same filters. */}
      {projectId ? <DefaultBlocks projectId={projectId} round={round}>{(a) => (a.quality.length > 0 ? <div className="data-quality"><QualityBlock a={a} /></div> : null)}</DefaultBlocks> : null}
    </div>
  );
}
