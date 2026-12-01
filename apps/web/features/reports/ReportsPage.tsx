"use client";

import { DataIcon } from "@/features/collection/icons";
import { ScreenFilters } from "@/features/shell/context/FilterSlotContext";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_EXPORTABLE_STATES, DATASET_STATES, REPORT_LOCALES, toReportLocale, type ReportFormat, type ReportLocale } from "@mdp/shared";
import { isApiError } from "@/features/shell/lib/api";
import { DataStateBanner } from "@/features/shell/components/DataStateBanner";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { useProjectCan } from "@/features/shell/context/useProjectCan";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { CheckField, FormError } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { STATE_LABEL_KEY } from "@/features/shell/lib/states";
import { StateTag } from "@/features/shell/ui/StateTag";
import { StatusTag } from "@/features/shell/ui/Tags";
import { fetchSummary } from "@/features/workflow/api";
import { provisionalShare } from "@/features/workflow/PipelineCard";
import {
  createReport,
  downloadUrl,
  fetchAllRuns,
  fetchReportSettings,
  fetchReports,
  fetchRuns,
  fetchSections,
  fetchTemplates,
  generateRun,
  type FileFormat,
  type ReportParametersBody,
  type ReportRun,
  type ReportSection,
  type ReportTemplate,
} from "./api";
import { AiCard } from "./AiCard";

/** 409 `validation_required`: the project only reports on validated data (docs/api/workflow.md, ADR-0025). */
function isValidationRequired(e: unknown): boolean {
  return isApiError(e) && e.code === "conflict" && (e.details as { reason?: string } | undefined)?.reason === "validation_required";
}
import { CatalogDialog } from "./CatalogDialog";
import { DistributionDialog } from "./DistributionDialog";
import { ReportPreview } from "./ReportPreview";
import "./reports.css";

/** A version of any report (Word, Excel or PowerPoint) sharing the current period and data states, with the format of its template. */
type HistoryRun = ReportRun & { format: FileFormat | null };

/** Export started from this screen: the version is polled until the worker has generated (or failed to generate) its file. */
interface ExportJob {
  reportId: string;
  runId: string;
}

const isActive = (r: Pick<ReportRun, "status"> | undefined | null) => Boolean(r && (r.status === "queued" || r.status === "running"));

function VersionHistory({
  title,
  note,
  runs,
  loading,
  failed,
  onRetry,
  onClose,
}: {
  title: string;
  /** Said above the list when it does not show everything. */
  note?: string | null;
  runs: HistoryRun[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("rep");
  const ts = useTranslations("state");
  const format = useFormatter();
  return (
    <Dialog title={title} onClose={onClose}>
      {loading ? (
        <LoadingState rows={2} />
      ) : failed ? (
        <ErrorState message={t("versions.error")} onRetry={onRetry} />
      ) : runs.length === 0 ? (
        <p>{t("versions.none")}</p>
      ) : (
        <ul className="rep-versions">
          {note ? <li className="small">{note}</li> : null}
          {runs.map((r) => (
            <li key={r.id} className="ui-card">
              {r.projectName ? (
                <p>
                  <strong>{r.projectName}</strong>
                  {" · "}
                  {r.reportTitle}
                </p>
              ) : null}
              <p>
                <strong>{format.dateTime(new Date(r.createdAt), { dateStyle: "medium", timeStyle: "short" })}</strong>
                {r.author ? ` · ${r.author}` : ""}
                {" · "}
                {t("versions.format", { format: r.format ?? "other" })}
              </p>
              <p className="small">
                {t("versions.params", {
                  template: r.parameters.templateName ?? "-",
                  period: r.parameters.period.label,
                  states: r.parameters.states.map((s) => ts(STATE_LABEL_KEY[s])).join(", "),
                })}
                {" · "}
                {t(`params.languageNames.${toReportLocale(r.parameters.locale)}`)}
              </p>
              {r.provisionalShare ? (
                <p className="small">{t("versions.provisional", { percent: format.number(r.provisionalShare, { style: "percent", maximumFractionDigits: 0 }) })}</p>
              ) : null}
              {r.status === "failed" ? <FormError>{t("export.error", { reason: r.error ?? "-" })}</FormError> : null}
              {r.status === "queued" || r.status === "running" ? <p className="small">{t("export.running")}</p> : null}
              {r.files.map((f) => (
                <a key={f.name} href={downloadUrl(r.id, f.format)} className="ui-btn" data-size="sm">
                  {t("versions.download", { name: f.name })}
                </a>
              ))}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

/**
 * Reports screen (docs/design/05-rapports.md, reference mock-up 05 of 25 Nov. 2026): filter bar, actions, sections on the
 * left, paper preview in the middle, preparation and optional AI on the right, distribution at the bottom. Word and Excel come from the API; the PDF is the browser print of the preview. Nothing here publishes data.
 */
export function ReportsPage() {
  const t = useTranslations("rep");
  const locale = useLocale();
  const format = useFormatter();
  const queryClient = useQueryClient();
  const { projectId, projectsLoading, rounds, roundId, setRoundId, roundsLoading } = useProjectContext();
  const canDraft = useProjectCan("report:draft", projectId);
  const canPublish = useProjectCan("report:publish", projectId);

  const [includeProvisional, setIncludeProvisional] = useState(false);
  // Language of the deliverables (files, drafts), chosen here; starts as the interface language (ADR-0030).
  const [reportLocale, setReportLocale] = useState<ReportLocale>(() => toReportLocale(locale));
  // Reports created during this visit, by template and parameters; avoids a second POST while the list is refreshing.
  const created = useRef<Map<string, string>>(new Map());
  const [job, setJob] = useState<ExportJob | null>(null);
  const [section, setSection] = useState<string | null>(null);
  // "Complete preview": every section of the template one under the other, instead of the section in focus.
  const [full, setFull] = useState(false);
  const [history, setHistory] = useState(false);
  const [allRuns, setAllRuns] = useState(false);
  const [distribution, setDistribution] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const settled = useRef<Set<string>>(new Set());

  const templates = useQuery({ queryKey: ["reports", "templates", projectId], queryFn: ({ signal }) => fetchTemplates(projectId, signal), enabled: Boolean(projectId) });
  // PDF copies need the conversion service: without it the PDF button keeps printing the preview from the browser.
  const settings = useQuery({ queryKey: ["reports", "settings", projectId], queryFn: ({ signal }) => fetchReportSettings(projectId as string, signal), enabled: Boolean(projectId), retry: false });
  const serverPdf = Boolean(settings.data?.capabilities?.pdf);
  const list = useMemo(() => (templates.data?.items ?? []).filter((x) => x.active), [templates.data]);
  // The narrative template (Word) drives the section list; Excel uses its own template at export time.
  const template: ReportTemplate | undefined = list.find((x) => x.format === "docx") ?? list[0];

  // The round chosen here is the round of the context bar: one selector, one source of truth (05-rapports.md gap 12).
  // With several rounds and none in focus, nothing is chosen for the user: a report on the wrong round would look right.
  // A project with a single round has only one possible answer.
  const round = rounds.find((r) => r.id === roundId) ?? (rounds.length === 1 ? rounds[0] : undefined);

  const workflowSummary = useQuery({ queryKey: ["workflow", "summary", projectId], queryFn: ({ signal }) => fetchSummary(projectId, signal), enabled: Boolean(projectId), retry: false });
  const share = provisionalShare(workflowSummary.data);

  const states = includeProvisional ? [...DATASET_STATES.filter((s) => s !== "ingested" && s !== "rejected")] : [...DEFAULT_EXPORTABLE_STATES];
  // Period of the round, shown next to it: the round is the only way to choose the dates of a report.
  const day = (d: string) => format.dateTime(new Date(`${d}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const periodLabel = round?.from && round?.to ? `${day(round.from)} – ${day(round.to)}` : null;
  const parameters: ReportParametersBody | null =
    round?.from && round?.to
      ? { period: { start: round.from, end: round.to, label: round.label, type: "custom" }, states, locale: reportLocale }
      : null;

  // The report (entity) exists as soon as a template and a dated round are known, so the preview needs no export first.
  // Same template, period, states and language: the existing report is reused; otherwise one is created, without any
  // file. The language is part of the key because the AI drafts of a report are written in its language.
  const paramsKey = (p: ReportParametersBody) => `${p.period.start}|${p.period.end}|${[...p.states].sort().join(",")}|${toReportLocale(p.locale)}`;
  const reportKey = (tplId: string, p: ReportParametersBody) => `${tplId}|${paramsKey(p)}`;
  async function ensureReport(tpl: ReportTemplate, p: ReportParametersBody): Promise<string> {
    if (!projectId) throw new Error("no-project");
    const key = reportKey(tpl.id, p);
    const known = created.current.get(key);
    if (known) return known;
    const existing = (await queryClient.fetchQuery({ queryKey: ["reports", "list", projectId], queryFn: ({ signal }) => fetchReports(projectId, signal), staleTime: 0 })).items.find(
      (r) => r.templateId === tpl.id && r.parameters && reportKey(tpl.id, r.parameters) === key,
    );
    if (existing) {
      created.current.set(key, existing.id);
      return existing.id;
    }
    if (!canDraft) throw new Error("no-right");
    const report = await createReport({ projectId, templateId: tpl.id, title: `${tpl.name} - ${p.period.label}`, parameters: p });
    created.current.set(key, report.id);
    return report.id;
  }
  const ensured = useQuery({
    queryKey: ["reports", "ensure", projectId, template?.id, parameters ? reportKey(template?.id ?? "", parameters) : null],
    queryFn: () => ensureReport(template as ReportTemplate, parameters as ReportParametersBody),
    enabled: Boolean(projectId && template && parameters),
    staleTime: Infinity,
    retry: false,
  });
  const previewReport = ensured.data ?? null;

  // The export just started: its version is polled until the worker settles it.
  const jobRuns = useQuery({
    queryKey: ["reports", "runs", job?.reportId ?? null],
    queryFn: ({ signal }) => fetchRuns((job as ExportJob).reportId, signal),
    enabled: Boolean(job),
    refetchInterval: (q) => {
      const run = q.state.data?.items.find((r) => r.id === job?.runId);
      return !run || isActive(run) ? 2000 : false;
    },
  });
  const jobRun = job ? (jobRuns.data?.items.find((r) => r.id === job.runId) ?? null) : null;

  /**
   * Versions are report runs, stored per report; Word and Excel use different templates, hence different reports. The
   * history lists the runs of every report of this project sharing the current period and states, whatever the format.
   */
  async function loadHistory(p: ReportParametersBody, signal?: AbortSignal): Promise<HistoryRun[]> {
    if (!projectId) return [];
    const wanted = paramsKey(p);
    const formatOf = new Map<string, ReportFormat>(list.map((x) => [x.id, x.format] as const));
    const reportFormat = new Map<string, ReportFormat | null>();
    const listed = await fetchReports(projectId, signal);
    for (const r of listed.items) {
      if (r.parameters && paramsKey(r.parameters) === wanted) reportFormat.set(r.id, formatOf.get(r.templateId) ?? null);
    }
    // Reports created during this visit may not be listed yet.
    for (const [key, id] of created.current) {
      const sep = key.indexOf("|");
      if (key.slice(sep + 1) === wanted && !reportFormat.has(id)) reportFormat.set(id, formatOf.get(key.slice(0, sep)) ?? null);
    }
    const perReport = await Promise.all(
      [...reportFormat].map(async ([id, fmt]) => (await fetchRuns(id, signal)).items.map((r): HistoryRun => ({ ...r, format: r.files[0]?.format ?? fmt }))),
    );
    return perReport.flat().sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  }
  const versions = useQuery({
    queryKey: ["reports", "history", projectId, parameters ? paramsKey(parameters) : null],
    queryFn: ({ signal }) => loadHistory(parameters as ReportParametersBody, signal),
    enabled: Boolean(history && projectId && parameters && list.length > 0),
    staleTime: 0,
    refetchInterval: (q) => (q.state.data?.some((r) => isActive(r)) ? 2000 : false),
  });

  // Every generated version, all projects together (a query key under "history": refreshed with it).
  const everyRun = useQuery({
    queryKey: ["reports", "history", "all"],
    queryFn: ({ signal }) => fetchAllRuns(signal),
    enabled: allRuns,
  });

  // Once the version settles, the history is refreshed so it lists the new file.
  useEffect(() => {
    if (!jobRun || isActive(jobRun) || settled.current.has(jobRun.id)) return;
    settled.current.add(jobRun.id);
    void queryClient.invalidateQueries({ queryKey: ["reports", "history"] });
  }, [jobRun, queryClient]);

  const sections = useQuery({
    queryKey: ["reports", "sections", previewReport],
    queryFn: ({ signal }) => fetchSections(previewReport as string, signal),
    enabled: Boolean(previewReport),
  });
  const sectionItems: ReportSection[] =
    sections.data?.items ??
    (template?.sections ?? template?.placeholders ?? []).map((p) => ({ key: p.key, title: p.title, kind: p.kind, hasData: true, aiDraftStatus: null }));
  const currentSection = sectionItems.find((s) => s.key === section) ?? sectionItems[0];
  const previewReady = Boolean(previewReport && currentSection);
  const currentIndex = currentSection ? sectionItems.findIndex((s) => s.key === currentSection.key) : -1;

  const exportMutation = useMutation({
    mutationFn: async (format: FileFormat) => {
      if (!projectId || !parameters) throw new Error("incomplete");
      // The PDF is a copy of the Word file made by the conversion service.
      const chosen = list.find((x) => x.format === (format === "pdf" ? "docx" : format));
      if (!chosen) throw new Error("no-template");
      const reportId = await ensureReport(chosen, parameters);
      const run = await generateRun(reportId, { parameters, ...(format === "pdf" ? { pdf: true } : {}) });
      return { reportId, runId: run.id };
    },
    onMutate: () => {
      setError(null);
      setJob(null);
    },
    onSuccess: async (started) => {
      setJob(started);
      await queryClient.invalidateQueries({ queryKey: ["reports", "history"] });
    },
    // Analysis after validation (ADR-0025): the project may refuse reports on data not yet validated.
    onError: (e) => setError(isValidationRequired(e) ? t("export.validationRequired") : t("export.startFailed")),
  });

  const generating = exportMutation.isPending || (Boolean(job) && !jobRuns.isError && (!jobRun || isActive(jobRun)));

  const hasFormat = (f: ReportFormat) => list.some((x) => x.format === f);
  const whyNot = !projectId
    ? t("export.needProject")
    : !canDraft
      ? t("export.noRight")
      : !parameters
        ? t("export.needPeriod")
        : generating
          ? t("export.running")
          : null;

  return (
    <section aria-labelledby="rep-title">
      <DataStateBanner share={includeProvisional ? share : 0} />
      <div className="rep-head">
        <h1 id="rep-title">{t("title")}</h1>
        <p className="rep-sub">{t("subtitle")}</p>
      </div>

      {/* Filter bar of the mock-up: project (shell selector), round, period of the round, data included. */}
      <div className="rep-bar">
        <ScreenFilters />
        <div className="rep-bar-fields" role="group" aria-label={t("params.title")}>
          <label className="rep-field">
            <span className="rep-lbl">{t("params.round")}</span>
            <select className="rep-select" value={round?.id ?? ""} disabled={roundsLoading || rounds.length === 0} onChange={(e) => setRoundId(e.target.value || null)}>
              {rounds.length === 0 ? <option value="">{t("params.noRound")}</option> : null}
              {rounds.length > 1 && !round ? <option value="">{t("params.chooseRound")}</option> : null}
              {rounds.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <div className="rep-field">
            <span className="rep-lbl">{t("bar.period")}</span>
            <span className="rep-period">{round ? (periodLabel ?? t("bar.noPeriod")) : "-"}</span>
          </div>
        </div>
        <div className="rep-bar-state">
          <StatusTag tone={includeProvisional ? "warning" : "success"}>{includeProvisional ? t("bar.provisional") : t("params.validatedOnly")}</StatusTag>
        </div>
      </div>

      <div className="rep-actions">
        <Button aria-pressed={full} disabled={!previewReady} onClick={() => setFull((v) => !v)}>
          {t("preview.full")}
        </Button>
        <Button variant="primary" disabled={Boolean(whyNot) || !hasFormat("docx")} aria-describedby="rep-why rep-job" onClick={() => exportMutation.mutate("docx")}>
          {t("export.docx")}
        </Button>
        {serverPdf ? (
          <Button variant="primary" disabled={Boolean(whyNot) || !hasFormat("docx")} aria-describedby="rep-why rep-job rep-pdf-note" onClick={() => exportMutation.mutate("pdf")}>
            {t("export.pdf")}
          </Button>
        ) : (
          <Button variant="primary" disabled={!previewReady} aria-describedby="rep-why" onClick={() => window.print()}>
            {t("export.pdf")}
          </Button>
        )}
        {serverPdf ? (
          <span id="rep-pdf-note" className="sr-only">
            {t("export.pdfServer")}
          </span>
        ) : null}
        <Button disabled={!projectId || !parameters} onClick={() => setHistory(true)}>
          {t("versions.open")}
        </Button>
        <Button onClick={() => setAllRuns(true)}>{t("versions.all")}</Button>
      </div>
      <p id="rep-why" className="small rep-why" role="status">
        {generating ? "" : (whyNot ?? "")}
      </p>
      <div id="rep-job" className="rep-job" role="status" aria-live="polite">
        {generating ? (
          <p className="small">{t("export.status.running")}</p>
        ) : jobRun?.status === "succeeded" ? (
          <p className="small rep-job-ready">
            <strong>{t("export.status.ready")}</strong>
            {jobRun.files.map((f) => (
              <a key={f.name} href={downloadUrl(jobRun.id, f.format)} className="ui-btn" data-size="sm">
                {t("versions.download", { name: f.name })}
              </a>
            ))}
          </p>
        ) : jobRun?.status === "failed" ? (
          <p className="small ui-error">{t("export.error", { reason: jobRun.error ?? "-" })}</p>
        ) : null}
      </div>
      {error ? <FormError>{error}</FormError> : null}

      {projectsLoading || (templates.isPending && projectId) ? (
        <LoadingState rows={4} />
      ) : !projectId ? (
        <EmptyState>{t("export.needProject")}</EmptyState>
      ) : templates.isError ? (
        <ErrorState message={t("error")} onRetry={() => templates.refetch()} />
      ) : list.length === 0 ? (
        <EmptyState>{t("empty.noTemplate")}</EmptyState>
      ) : (
        <>
          <div className="rep-layout">
            <section className="rep-card rep-secs-card" aria-labelledby="rep-secs-title">
              <h2 id="rep-secs-title" className="rep-card-title">
                <DataIcon name="list" size={18} />
                {t("sections.heading")}
              </h2>
              <p className="small rep-card-hint">{t("sections.hint")}</p>
              <ul className="rep-secs" aria-label={t("sections.title")}>
                {sectionItems.map((s, i) => (
                  <li key={s.key}>
                    <button
                      type="button"
                      aria-current={!full && s.key === currentSection?.key}
                      onClick={() => {
                        setFull(false);
                        setSection(s.key);
                      }}
                    >
                      <span className="rep-secnum" aria-hidden="true">
                        {i + 1}
                      </span>
                      <span className="rep-sectitle">{s.title}</span>
                      <span className="rep-tag" data-kind={s.kind}>
                        {t(`section.${s.kind}`)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <div className="rep-main">
              <div className="rep-preview-bar">
                <h2 className="rep-card-title">
                  <DataIcon name="eye" size={18} />
                  {t("preview.heading")}
                </h2>
                {previewReady && !full && sectionItems.length > 1 ? (
                  <div className="rep-pager">
                    <Button size="sm" disabled={currentIndex <= 0} onClick={() => setSection(sectionItems[currentIndex - 1]?.key ?? null)}>
                      {t("preview.prev")}
                    </Button>
                    <span className="small" role="status">
                      {t("preview.sectionOf", { current: currentIndex + 1, total: sectionItems.length })}
                    </span>
                    <Button size="sm" disabled={currentIndex >= sectionItems.length - 1} onClick={() => setSection(sectionItems[currentIndex + 1]?.key ?? null)}>
                      {t("preview.next")}
                    </Button>
                  </div>
                ) : null}
              </div>
              {previewReady && previewReport && currentSection ? (
                (full ? sectionItems : [currentSection]).map((s) => (
                  <ReportPreview
                    key={`${previewReport}-${s.key}`}
                    reportId={previewReport}
                    section={s.key}
                    title={s.title}
                    provisional={includeProvisional}
                    page={sectionItems.findIndex((x) => x.key === s.key) + 1}
                    total={sectionItems.length}
                  />
                ))
              ) : ensured.isPending && ensured.fetchStatus !== "idle" ? (
                <LoadingState rows={4} />
              ) : ensured.isError ? (
                !canDraft ? <EmptyState>{t("export.noRight")}</EmptyState> : <ErrorState message={t("preview.error")} onRetry={() => ensured.refetch()} />
              ) : !parameters ? (
                <EmptyState>{t("export.needPeriod")}</EmptyState>
              ) : (
                <EmptyState>{t("preview.empty")}</EmptyState>
              )}
            </div>

            <div className="rep-side">
              <section className="rep-card" aria-labelledby="rep-prep-title">
                <h2 id="rep-prep-title" className="rep-card-title">
                  <DataIcon name="sliders" size={18} />
                  {t("prep.title")}
                </h2>
                <div className="rep-field">
                  <span className="rep-lbl">{t("params.template")}</span>
                  <span className="rep-period">{template?.name ?? "-"}</span>
                </div>
                <label className="rep-field">
                  <span className="rep-lbl">{t("params.language")}</span>
                  <select className="rep-select" value={reportLocale} onChange={(e) => setReportLocale(toReportLocale(e.target.value))} aria-describedby="rep-lang-help">
                    {REPORT_LOCALES.map((l) => (
                      <option key={l} value={l}>
                        {t(`params.languageNames.${l}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <p id="rep-lang-help" className="tiny">
                  {t("params.languageHelp")}
                </p>
                <div className="rep-states">
                  <span className="rep-lbl">{t("prep.dataState")}</span>
                  {!includeProvisional ? (
                    <StatusTag tone="success">{t("params.validatedOnly")}</StatusTag>
                  ) : (
                    <p className="small">
                      <StateTag state="provisional" /> {t("params.provisionalWarning", { percent: share === null ? "-" : `${Math.round(share * 100)} %` })}
                    </p>
                  )}
                  <CheckField label={t("params.includeProvisional")} checked={includeProvisional} onChange={(e) => setIncludeProvisional(e.target.checked)} />
                  <Link href="/validation" className="rep-link">
                    {t("prep.toValidation")}
                  </Link>
                </div>
                <div className="rep-more" role="group" aria-label={t("prep.others")}>
                  <Button size="sm" disabled={Boolean(whyNot) || !hasFormat("xlsx")} aria-describedby="rep-why rep-job" onClick={() => exportMutation.mutate("xlsx")}>
                    {t("export.xlsx")}
                  </Button>
                  <Button size="sm" disabled={Boolean(whyNot) || !hasFormat("pptx")} aria-describedby="rep-why rep-job" onClick={() => exportMutation.mutate("pptx")}>
                    {t("export.pptx")}
                  </Button>
                  <Button size="sm" onClick={() => setCatalogOpen(true)}>
                    {t("catalog.open")}
                  </Button>
                </div>
              </section>

              <section className="rep-card" aria-labelledby="rep-assist-title">
                <h2 id="rep-assist-title" className="rep-card-title">
                  <DataIcon name="spark" size={18} />
                  {t("assist.title")}{" "}
                  <span className="ui-tag" data-tone="info">
                    {t("assist.optional")}
                  </span>
                </h2>
                <AiCard projectId={projectId} templateId={template?.id ?? null} parameters={parameters} disabledReason={t("export.needPeriod")} />
              </section>
            </div>
          </div>

          <section className="rep-card rep-diffusion" aria-labelledby="rep-dist-title">
            <h2 id="rep-dist-title" className="rep-card-title">
              <DataIcon name="send" size={18} />
              {t("diffusion.title")}
            </h2>
            <p className="small rep-card-hint">{previewReport ? t("diffusion.hint") : <span id="rep-dist-why">{t("dist.needReport")}</span>}</p>
            <Button disabled={!previewReport} aria-describedby={previewReport ? undefined : "rep-dist-why"} onClick={() => setDistribution(true)}>
              {t("dist.open")}
            </Button>
          </section>
        </>
      )}

      {distribution && previewReport ? (
        <DistributionDialog reportId={previewReport} templates={list} canPublish={canPublish} onClose={() => setDistribution(false)} />
      ) : null}
      {catalogOpen && projectId ? <CatalogDialog projectId={projectId} locale={reportLocale} onClose={() => setCatalogOpen(false)} /> : null}
      {allRuns ? (
        <VersionHistory
          title={t("versions.all")}
          note={everyRun.data && everyRun.data.total > everyRun.data.items.length ? t("versions.allPartial", { shown: everyRun.data.items.length, total: everyRun.data.total }) : null}
          runs={(everyRun.data?.items ?? []).map((r) => ({ ...r, format: r.files[0]?.format ?? null }))}
          loading={everyRun.isPending}
          failed={everyRun.isError}
          onRetry={() => everyRun.refetch()}
          onClose={() => setAllRuns(false)}
        />
      ) : null}
      {history ? (
        <VersionHistory
          title={t("versions.title")}
          runs={versions.data ?? []}
          loading={versions.isPending}
          failed={versions.isError}
          onRetry={() => versions.refetch()}
          onClose={() => setHistory(false)}
        />
      ) : null}
    </section>
  );
}
