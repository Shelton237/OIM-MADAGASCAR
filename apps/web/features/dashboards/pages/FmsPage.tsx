"use client";

import "../styles/dashboards.css";
import { useEffect, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { can } from "@mdp/shared";
import { useSession } from "@/features/shell/auth/SessionProvider";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { DataStateBanner } from "@/features/shell/components/DataStateBanner";
import { SelectField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { fetchSurveyForms, fetchSurveyQuestions, fetchSurveySummary } from "../api/endpoints";
import { useSites } from "../api/hooks";
import { PeriodPicker, usePeriodDates } from "../filters/PeriodPicker";
import { DashboardProvider, useProvisionalCollector } from "../lib/context";
import { DEFAULT_MIN_COUNT, sampleStatus } from "../lib/format";
import { localized } from "../lib/localized";
import { useUrlParam } from "../lib/url-state";
import type { PeriodPreset, QuerySpec, SurveyQuestion } from "../types";
import { BarRows, MiniDonut } from "../ui/primitives";
import { WidgetFrame } from "../ui/WidgetFrame";

export function FmsPage() {
  const t = useTranslations("fms");
  const { projectId, projectsLoading, projectsError } = useProjectContext();
  if (projectsLoading) return <LoadingState />;
  if (projectsError) return <ErrorState message={t("error")} />;
  if (!projectId)
    return (
      <section aria-labelledby="fms-title">
        <h1 id="fms-title">{t("title")}</h1>
        <EmptyState>{t("empty.noForm")}</EmptyState>
      </section>
    );
  return <ProjectFms projectId={projectId} />;
}

/**
 * Survey results generated from the form schema: question list, labels, types and choices all come from the
 * API (R-KB-2); nothing about a questionnaire is written in this file.
 */
export function ProjectFms({ projectId }: { projectId: string }) {
  const t = useTranslations("fms");
  const tc = useTranslations("common");
  const locale = useLocale();
  const { user } = useSession();
  const canAdmin = can(user, "form:map", { id: projectId, countryId: user.countryId });
  const sites = useSites(projectId);
  const siteParam = useUrlParam("site");
  const [preset, setPreset] = useState<PeriodPreset>("last90");
  const period = usePeriodDates(preset);
  const provisional = useProvisionalCollector();

  const forms = useQuery({ queryKey: ["dash", "survey-forms", projectId], queryFn: ({ signal }) => fetchSurveyForms(projectId, signal) });
  const [formId, setFormId] = useState<string | null>(null);
  const activeForm = forms.data?.find((f) => f.formId === formId) ?? forms.data?.[0];
  const siteId = siteParam.value && sites.data?.some((s) => s.id === siteParam.value) ? siteParam.value : undefined;
  const params = { ...period, siteId };

  const summary = useQuery({
    queryKey: ["dash", "survey-summary", activeForm?.formId, preset, siteId],
    queryFn: ({ signal }) => fetchSurveySummary(activeForm?.formId as string, params, signal),
    enabled: Boolean(activeForm),
  });
  const questions = useQuery({
    queryKey: ["dash", "survey-questions", activeForm?.formId, preset, siteId],
    queryFn: ({ signal }) => fetchSurveyQuestions(activeForm?.formId as string, params, signal),
    enabled: Boolean(activeForm),
  });

  const report = provisional.report;

  if (forms.isPending) return <LoadingState />;
  if (forms.isError) return <ErrorState message={t("error")} onRetry={() => void forms.refetch()} />;
  if (!activeForm)
    return (
      <section aria-labelledby="fms-title">
        <h1 id="fms-title">{t("title")}</h1>
        <EmptyState action={canAdmin ? <a href="/admin">{t("empty.configure")}</a> : null}>{t("empty.noForm")}</EmptyState>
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
    <section aria-labelledby="fms-title" className="dsb-page">
      <DataStateBanner share={provisional.known ? provisional.max : null} />
      <div className="dsb-pagehead">
        <div>
          <h1 id="fms-title">{t("title")}</h1>
          {summary.data ? (
            <p className="small">
              {t("subtitle", { form: localized(summary.data.form.name, locale), count: summary.data.respondentCount })}
            </p>
          ) : null}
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
          <PeriodPicker value={preset} onChange={setPreset} />
        </div>
      </div>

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
              <section className="ui-card" aria-labelledby="fms-yesno">
                <h2 id="fms-yesno">{t("yesno.title")}</h2>
                <p className="small">{t("yesno.hint")}</p>
                <div className="dsb-donuts">
                  {yesNo.map((q) => (
                    <YesNoCard key={q.questionKey} q={q} spec={spec(q)} report={report} />
                  ))}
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
    >
      <p className="tiny">{t("card.base", { count: format.number(q.base) })}</p>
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
                      <td className="num">{c.suppressed || c.share === null ? "—" : `${c.share} %`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <BarRows
              items={choices.map((c) => {
                const text = localized(c.label, locale);
                const hidden = c.suppressed || c.count === null || c.share === null;
                return {
                  key: c.choiceKey,
                  label: text,
                  valueText: hidden ? `< ${DEFAULT_MIN_COUNT}` : `${c.share} %`,
                  fill: c.share ?? 0,
                  aria: hidden ? text : t("card.choiceAria", { label: text, count: c.count as number, share: c.share as number }),
                };
              })}
            />
          )}
          {q.type === "multiple" ? <p className="tiny">{t("card.multiple")}</p> : null}
          {q.sinceVersion ? <p className="tiny">{t("card.versionNote", { version: q.sinceVersion })}</p> : null}
        </>
      )}
    </WidgetFrame>
  );
}

function YesNoCard({ q, spec, report }: { q: SurveyQuestion; spec: QuerySpec; report: (id: string, s: number | null) => void }) {
  const t = useTranslations("fms");
  const locale = useLocale();
  useReport(`q-${q.questionKey}`, q.provisionalShare, report);
  const label = localized(q.label, locale, q.questionKey);
  const status = q.suppressed ? "suppressed" : sampleStatus(q.base);
  const yes = q.yesShare ?? null;
  const hidden = status === "suppressed" || yes === null;
  const no = yes === null ? 0 : 100 - yes;
  return (
    <WidgetFrame
      id={`q-${q.questionKey}`}
      title={label}
      status="ready"
      asOf={q.asOf}
      provisionalShare={q.provisionalShare}
      spec={spec}
      headingLevel={3}
    >
      <div className="dsb-yesno">
        {hidden ? (
          <p className="small">{t("suppressed")}</p>
        ) : (
          <MiniDonut percent={yes as number} label={t("yesno.aria", { label, yes, no })} />
        )}
        <p className="tiny">{t("card.base", { count: q.base })}</p>
        {status === "low" ? <p className="tiny dsb-low">⚠ {t("lowSample", { count: q.base })}</p> : null}
      </div>
    </WidgetFrame>
  );
}
