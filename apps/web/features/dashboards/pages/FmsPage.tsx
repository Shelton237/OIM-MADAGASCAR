"use client";

import "../styles/dashboards.css";
import "../styles/fmp.css";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { can } from "@mdp/shared";
import { useSession } from "@/features/shell/auth/SessionProvider";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { DataStateBanner } from "@/features/shell/components/DataStateBanner";
import { NoProjectState } from "@/features/shell/components/NoProjectState";
import { SelectField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { fetchSurveyForms, fetchSurveyQuestions, fetchSurveySummary } from "../api/endpoints";
import { useSites } from "../api/hooks";
import { usePeriodDates } from "../filters/PeriodPicker";
import { roundScope } from "../lib/filters";
import { FlowsTabs } from "../ui/FlowsTabs";
import { ScreenFilters } from "@/features/shell/context/FilterSlotContext";
import { RoundScopeNote } from "../ui/RoundScopeNote";
import type { RoundSummary } from "@/features/shell/lib/context-api";
import { DashboardProvider, useProvisionalCollector } from "../lib/context";
import { DEFAULT_MIN_COUNT, sampleStatus } from "../lib/format";
import { localized } from "../lib/localized";
import { useUrlParam } from "../lib/url-state";
import { useRefetchOnLocaleChange } from "../lib/locale-refresh";
import type { PeriodPreset, QuerySpec, SurveyQuestion } from "../types";
import { BarRows } from "../ui/primitives";
import { WidgetFrame } from "../ui/WidgetFrame";

const PRESETS: PeriodPreset[] = ["last7", "last30", "last90", "last365", "all"];

export function FmsPage() {
  const t = useTranslations("fms");
  const { projectId, projectsLoading, projectsError, projectsFailure, refetchProjects, rounds, roundId } = useProjectContext();
  if (projectsLoading) return <LoadingState />;
  if (projectsError) return <ErrorState message={t("error")} error={projectsFailure} onRetry={refetchProjects} />;
  if (!projectId)
    return (
      <section aria-labelledby="fms-title">
        <h1 id="fms-title">{t("title")}</h1>
        <NoProjectState />
      </section>
    );
  return <ProjectFms projectId={projectId} round={rounds.find((r) => r.id === roundId) ?? null} />;
}

/**
 * Survey results generated from the form schema: question list, labels, types and choices all come from the
 * API (R-KB-2); nothing about a questionnaire is written in this file.
 */
export function ProjectFms({ projectId, round = null }: { projectId: string; round?: RoundSummary | null }) {
  const scope = useMemo(() => roundScope(round), [round]);
  const t = useTranslations("fms");
  const tc = useTranslations("common");
  const locale = useLocale();
  const format = useFormatter();
  const { user } = useSession();
  const canAdmin = can(user, "form:map", { id: projectId, countryId: user.countryId });
  useRefetchOnLocaleChange();
  const sites = useSites(projectId);
  const siteParam = useUrlParam("site");
  const periodParam = useUrlParam("period");
  const preset: PeriodPreset = PRESETS.includes(periodParam.value as PeriodPreset) ? (periodParam.value as PeriodPreset) : "all";
  const presetPeriod = usePeriodDates(preset);
  // The round in focus replaces the period of the screen: no answer outside its dates is counted.
  const period = useMemo(() => (scope ? { ...presetPeriod, from: scope.from, to: scope.to } : presetPeriod), [presetPeriod, scope]);
  const provisional = useProvisionalCollector();

  const forms = useQuery({ queryKey: ["dash", "survey-forms", projectId], queryFn: ({ signal }) => fetchSurveyForms(projectId, signal) });
  const [formId, setFormId] = useState<string | null>(null);
  const activeForm = forms.data?.find((f) => f.formId === formId) ?? forms.data?.[0];
  const siteId = siteParam.value && sites.data?.some((s) => s.id === siteParam.value) ? siteParam.value : undefined;
  const selectedSite = siteId ? sites.data?.find((s) => s.id === siteId) : undefined;
  const params = { ...period, siteId, projectId };

  const summary = useQuery({
    queryKey: ["dash", "survey-summary", projectId, activeForm?.formId, preset, scope?.from ?? null, scope?.to ?? null, siteId],
    queryFn: ({ signal }) => fetchSurveySummary(activeForm?.formId as string, params, signal),
    enabled: Boolean(activeForm),
  });
  const questions = useQuery({
    queryKey: ["dash", "survey-questions", projectId, activeForm?.formId, preset, scope?.from ?? null, scope?.to ?? null, siteId],
    queryFn: ({ signal }) => fetchSurveyQuestions(activeForm?.formId as string, params, signal),
    enabled: Boolean(activeForm),
  });

  const report = provisional.report;

  if (forms.isPending) return <LoadingState />;
  if (forms.isError) return <ErrorState message={t("error")} error={forms.error} onRetry={() => void forms.refetch()} />;
  if (!activeForm)
    return (
      <section aria-labelledby="fms-title">
        <h1 id="fms-title">{t("title")}</h1>
        <EmptyState action={canAdmin ? <Link href="/admin/forms">{t("empty.configure")}</Link> : null}>{t("empty.noForm")}</EmptyState>
      </section>
    );

  const items = questions.data ?? [];
  const choiceQuestions = items.filter((q) => q.type !== "yesno");
  const yesNo = items.filter((q) => q.type === "yesno");
  const spec = (q: SurveyQuestion): QuerySpec => ({
    projectId,
    formId: activeForm.formId,
    siteIds: siteId ? [siteId] : undefined,
    from: period.from,
    to: period.to,
    groupBy: "field",
    groupField: q.questionKey,
  });

  return (
    <section aria-labelledby="fms-title" className="dsb-page fmp fms">
      <DataStateBanner share={provisional.known ? provisional.max : null} upTo={provisional.known > 1} />
      <FlowsTabs />
      <div className="dsb-pagehead">
        <div>
          <h1 id="fms-title">{t("title")}</h1>
          {summary.data ? (
            <p className="small">
              {t("subtitle", { form: localized(summary.data.form.name, locale), count: summary.data.respondentCount }).replace(
                String(summary.data.respondentCount),
                format.number(summary.data.respondentCount, { useGrouping: "always" }),
              )}
              {summary.data.description ? ` · ${localized(summary.data.description, locale)}` : ""}
              {selectedSite ? ` · ${selectedSite.shortName}` : ""}
            </p>
          ) : null}
          <ScreenFilters />
          <RoundScopeNote round={round} />
        </div>
        <div className="dsb-toolbar">
          {forms.data.length > 1 ? (
            <SelectField label={t("form")} value={activeForm.formId} onChange={(e) => setFormId(e.target.value)}>
              {forms.data.map((f) => (
                <option key={f.formId} value={f.formId}>
                  {localized(f.name, locale)}
                </option>
              ))}
            </SelectField>
          ) : null}
          <div className="dsb-chips" role="group" aria-label={t("filter.aria")}>
            <button type="button" className="dsb-chip" aria-pressed={!siteId} onClick={() => siteParam.set(null)}>
              {t("filter.all")}
            </button>
            {(sites.data ?? []).map((s) => (
              <button key={s.id} type="button" className="dsb-chip" aria-pressed={s.id === siteId} onClick={() => siteParam.set(s.id)}>
                {s.shortName}
              </button>
            ))}
          </div>
        </div>
      </div>

      <DashboardProvider projectId={projectId} filters={{}} reportState={report}>
        {questions.isPending ? (
          <div className="dsb-three">
            {[0, 1, 2].map((i) => (
              <WidgetFrame key={i} id={`fms-sk-${i}`} title={tc("loading")} status="loading" />
            ))}
          </div>
        ) : questions.isError ? (
          <ErrorState message={t("error")} onRetry={() => void questions.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState>{t("empty.noResponses")}</EmptyState>
        ) : (
          <>
            <div className="dsb-three">
              {choiceQuestions.map((q) => (
                <ChoiceCard key={q.questionKey} q={q} spec={spec(q)} report={report} />
              ))}
            </div>
            {yesNo.length > 0 ? (
              <section className="dsb-frame" aria-labelledby="fms-yesno">
                <header className="dsb-frame-head">
                  <h2 id="fms-yesno" className="dsb-frame-title">
                    {t("yesno.title")}
                  </h2>
                  <p className="fmp-hint">{t("yesno.hint")}</p>
                </header>
                <div className="dsb-frame-body">
                  <div className="fms-rings">
                    {yesNo.map((q) => (
                      <YesNoCard key={q.questionKey} q={q} report={report} />
                    ))}
                  </div>
                </div>
              </section>
            ) : null}
          </>
        )}
      </DashboardProvider>
    </section>
  );
}

function useReport(id: string, share: number, report: (id: string, share: number | null) => void) {
  useEffect(() => {
    report(id, share);
    return () => report(id, null);
  }, [id, share, report]);
}

function ChoiceCard({ q, spec, report }: { q: SurveyQuestion; spec: QuerySpec; report: (id: string, s: number | null) => void }) {
  const t = useTranslations("fms");
  const locale = useLocale();
  const format = useFormatter();
  const [table, setTable] = useState(false);
  useReport(`q-${q.questionKey}`, q.provisionalShare, report);
  const label = localized(q.label, locale, q.questionKey);
  const status = q.suppressed ? "suppressed" : sampleStatus(q.base);
  const choices = q.choices ?? [];
  const maxShare = Math.max(0, ...choices.map((c) => c.share ?? 0));

  return (
    <WidgetFrame
      id={`q-${q.questionKey}`}
      title={label}
      status="ready"
      asOf={q.asOf}
      provisionalShare={q.provisionalShare}
      spec={spec}
      tableToggle={status === "suppressed" ? undefined : { showTable: table, onToggle: () => setTable((v) => !v) }}
      headingLevel={2}
      bare
    >
      {/* Visible base: it changes with the monitoring point filter even when the shares are close. */}
      <p className="tiny fms-base">{t("card.base", { count: format.number(q.base) })}</p>
      {status === "suppressed" ? (
        <p className="small">{t("suppressed")}</p>
      ) : (
        <>
          {status === "low" ? <p className="tiny dsb-low">⚠ {t("lowSample", { count: q.base })}</p> : null}
          {table ? (
            <div className="ui-tablewrap dsb-scroll" tabIndex={0} role="region" aria-label={label}>
              <table className="ui-table">
                <caption className="sr-only">{label}</caption>
                <thead>
                  <tr>
                    <th scope="col" />
                    <th scope="col" className="num">{t("card.count")}</th>
                    <th scope="col" className="num">{t("card.share")}</th>
                  </tr>
                </thead>
                <tbody>
                  {choices.map((c) => (
                    <tr key={c.choiceKey}>
                      <th scope="row">{localized(c.label, locale)}</th>
                      <td className="num">{c.suppressed || c.count === null ? `< ${DEFAULT_MIN_COUNT}` : format.number(c.count)}</td>
                      <td className="num">{c.suppressed || c.share === null ? "-" : `${c.share} %`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="fmp-profile">
            <BarRows
              items={choices.map((c) => {
                const text = localized(c.label, locale);
                const hidden = c.suppressed || c.count === null || c.share === null;
                return {
                  key: c.choiceKey,
                  label: text,
                  valueText: hidden ? `< ${DEFAULT_MIN_COUNT}` : `${c.share} %`,
                  fill: maxShare > 0 ? ((c.share ?? 0) / maxShare) * 100 : 0,
                  aria: hidden ? text : t("card.choiceAria", { label: text, count: c.count as number, share: c.share as number }),
                };
              })}
            />
            </div>
          )}
          {q.type === "multiple" ? <p className="sr-only">{t("card.multiple")}</p> : null}
          {q.sinceVersion ? <p className="tiny">{t("card.versionNote", { version: q.sinceVersion })}</p> : null}
        </>
      )}
    </WidgetFrame>
  );
}

function YesNoCard({ q, report }: { q: SurveyQuestion; report: (id: string, s: number | null) => void }) {
  const t = useTranslations("fms");
  const locale = useLocale();
  useReport(`q-${q.questionKey}`, q.provisionalShare, report);
  const label = localized(q.label, locale, q.questionKey);
  const status = q.suppressed ? "suppressed" : sampleStatus(q.base);
  const yes = q.yesShare ?? null;
  const hidden = status === "suppressed" || yes === null;
  const no = yes === null ? 0 : 100 - yes;
  // A majority of "yes" is drawn in green unless the project says that a high share is unfavourable.
  const good = !hidden && yes > 50 && q.favourable !== "down";
  const colour = good ? "var(--fmp-ok)" : "var(--fmp-cobalt)";
  const r = 34;
  const c = 2 * Math.PI * r;
  const len = hidden ? 0 : (c * yes) / 100;
  return (
    <div className="fms-ring" data-widget-id={`q-${q.questionKey}`}>
      {hidden ? (
        <svg viewBox="0 0 84 84" aria-hidden="true">
          <circle cx="42" cy="42" r={r} fill="none" stroke="var(--fmp-line)" strokeWidth="12" />
        </svg>
      ) : (
        <svg viewBox="0 0 84 84" role="img" aria-label={t("yesno.aria", { label, yes, no })}>
          <circle cx="42" cy="42" r={r} fill="none" stroke="var(--fmp-line)" strokeWidth="12" />
          <circle
            cx="42"
            cy="42"
            r={r}
            fill="none"
            stroke={colour}
            strokeWidth="12"
            strokeDasharray={`${len.toFixed(1)} ${(c - len).toFixed(1)}`}
            transform="rotate(-90 42 42)"
          />
        </svg>
      )}
      <div className="fms-ring-legend">
        <h3>{label}</h3>
        {hidden ? (
          <p className="tiny">{t("suppressed")}</p>
        ) : (
          <ul>
            <li>
              <i style={{ background: colour }} aria-hidden="true" />
              {t("yesno.yes")} <b>{yes} %</b>
            </li>
            <li>
              <i style={{ background: "var(--fmp-line)" }} aria-hidden="true" />
              {t("yesno.no")} <b>{no} %</b>
            </li>
          </ul>
        )}
        <p className="sr-only">{t("card.base", { count: q.base })}</p>
        {status === "low" ? <p className="tiny dsb-low">⚠ {t("lowSample", { count: q.base })}</p> : null}
      </div>
    </div>
  );
}
