"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_EXPORTABLE_STATES, DATASET_STATES, type ReportFormat } from "@mdp/shared";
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
import { useToast } from "@/features/shell/ui/Toast";
import { fetchSummary } from "@/features/workflow/api";
import { provisionalShare } from "@/features/workflow/PipelineCard";
import {
  createReport,
  downloadUrl,
  fetchReports,
  fetchRuns,
  fetchSections,
  fetchTemplates,
  generateRun,
  type ReportParametersBody,
  type ReportRun,
  type ReportSection,
  type ReportTemplate,
} from "./api";
import { AiCard } from "./AiCard";
import { ReportPreview } from "./ReportPreview";
import "./reports.css";

function VersionHistory({ runs, onClose }: { runs: ReportRun[]; onClose: () => void }) {
  const t = useTranslations("rep");
  const ts = useTranslations("state");
  const format = useFormatter();
  return (
    <Dialog title={t("versions.title")} onClose={onClose}>
      {runs.length === 0 ? (
        <p>{t("versions.none")}</p>
      ) : (
        <ul className="rep-versions">
          {runs.map((r) => (
            <li key={r.id} className="ui-card">
              <p>
                <strong>{format.dateTime(new Date(r.createdAt), { dateStyle: "medium", timeStyle: "short" })}</strong>
                {r.author ? ` · ${r.author}` : ""}
              </p>
              <p className="small">
                {t("versions.params", {
                  template: r.parameters.templateName ?? "-",
                  period: r.parameters.period.label,
                  states: r.parameters.states.map((s) => ts(STATE_LABEL_KEY[s])).join(", "),
                })}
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
 * Reports screen (docs/design/05-rapports.md, mockup "Rapports"): round selector, optional AI, numbered sections and a
 * paper preview. Word and Excel come from the API; the PDF is the browser print of the preview. Nothing here publishes data.
 */
export function ReportsPage() {
  const t = useTranslations("rep");
  const locale = useLocale();
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const { projectId, projectsLoading, rounds, roundId, setRoundId, roundsLoading } = useProjectContext();
  const canDraft = useProjectCan("report:draft", projectId);

  const [includeProvisional, setIncludeProvisional] = useState(false);
  // Reports created during this visit, by template and parameters; avoids a second POST while the list is refreshing.
  const created = useRef<Map<string, string>>(new Map());
  const [activeReport, setActiveReport] = useState<string | null>(null);
  const [section, setSection] = useState<string | null>(null);
  const [history, setHistory] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const announced = useRef<Set<string>>(new Set());

  const templates = useQuery({ queryKey: ["reports", "templates", projectId], queryFn: ({ signal }) => fetchTemplates(projectId, signal), enabled: Boolean(projectId) });
  const list = useMemo(() => (templates.data?.items ?? []).filter((x) => x.active), [templates.data]);
  // The narrative template (Word) drives the section list; Excel uses its own template at export time.
  const template: ReportTemplate | undefined = list.find((x) => x.format === "docx") ?? list[0];

  // The round chosen here is the round of the context bar: one selector, one source of truth (05-rapports.md gap 12).
  const round = rounds.find((r) => r.id === roundId) ?? rounds[0];

  const workflowSummary = useQuery({ queryKey: ["workflow", "summary", projectId], queryFn: ({ signal }) => fetchSummary(projectId, signal), enabled: Boolean(projectId), retry: false });
  const share = provisionalShare(workflowSummary.data);

  const states = includeProvisional ? [...DATASET_STATES.filter((s) => s !== "ingested" && s !== "rejected")] : [...DEFAULT_EXPORTABLE_STATES];
  const parameters: ReportParametersBody | null =
    round?.from && round?.to
      ? { period: { start: round.from, end: round.to, label: round.label, type: "custom" }, states, locale: locale === "en" ? "en" : "fr" }
      : null;

  // The report (entity) exists as soon as a template and a dated round are known, so the preview needs no export first.
  // Same template and same period and states: the existing report is reused; otherwise one is created, without any file.
  const reportKey = (tplId: string, p: ReportParametersBody) => `${tplId}|${p.period.start}|${p.period.end}|${[...p.states].sort().join(",")}`;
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
  const runsReport = activeReport ?? previewReport;

  const runs = useQuery({
    queryKey: ["reports", "runs", runsReport],
    queryFn: ({ signal }) => fetchRuns(runsReport as string, signal),
    enabled: Boolean(runsReport),
    refetchInterval: (q) => (q.state.data?.items.some((r) => r.status === "queued" || r.status === "running") ? 2000 : false),
  });
  const runList = runs.data?.items ?? [];
  const latest = runList[0];
  const generating = Boolean(latest && (latest.status === "queued" || latest.status === "running"));

  // Announce the end of a generation once.
  useEffect(() => {
    if (!activeReport || !latest || announced.current.has(latest.id)) return;
    if (latest.status === "succeeded") {
      announced.current.add(latest.id);
      notify(t("export.done", { name: latest.files[0]?.name ?? "" }));
    } else if (latest.status === "failed") {
      announced.current.add(latest.id);
      notify(t("export.error", { reason: latest.error ?? "-" }), "error");
    }
  }, [activeReport, latest, notify, t]);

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

  const exportMutation = useMutation({
    mutationFn: async (format: ReportFormat) => {
      if (!projectId || !parameters) throw new Error("incomplete");
      const chosen = list.find((x) => x.format === format);
      if (!chosen) throw new Error("no-template");
      const reportId = await ensureReport(chosen, parameters);
      await generateRun(reportId, { parameters });
      return reportId;
    },
    onSuccess: async (reportId) => {
      setError(null);
      setActiveReport(reportId);
      await queryClient.invalidateQueries({ queryKey: ["reports", "runs", reportId] });
    },
    onError: () => setError(t("export.startFailed")),
  });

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
        <div>
          <h1 id="rep-title">{t("title")}</h1>
          <p className="rep-sub">{t("subtitle")}</p>
        </div>
        <div className="rep-toolbar">
          <Button disabled={Boolean(whyNot) || !hasFormat("docx") || exportMutation.isPending} aria-describedby="rep-why" onClick={() => exportMutation.mutate("docx")}>
            {t("export.docx")}
          </Button>
          <Button disabled={!previewReady} aria-describedby="rep-why" onClick={() => window.print()}>
            {t("export.pdf")}
          </Button>
        </div>
      </div>
      <p id="rep-why" className="small rep-why" role="status">
        {generating ? t("export.running") : (whyNot ?? "")}
      </p>
      {error ? <FormError>{error}</FormError> : null}
      {activeReport && latest?.status === "failed" ? <FormError>{t("export.error", { reason: latest.error ?? "-" })}</FormError> : null}

      {projectsLoading || (templates.isPending && projectId) ? (
        <LoadingState rows={4} />
      ) : !projectId ? (
        <EmptyState>{t("export.needProject")}</EmptyState>
      ) : templates.isError ? (
        <ErrorState message={t("error")} onRetry={() => templates.refetch()} />
      ) : list.length === 0 ? (
        <EmptyState>{t("empty.noTemplate")}</EmptyState>
      ) : (
        <div className="rep-layout">
          <div className="rep-side">
            <section className="rep-card" aria-label={t("params.title")}>
              <label className="rep-field">
                <span className="rep-lbl">{t("params.round")}</span>
                <select
                  className="rep-select"
                  value={round?.id ?? ""}
                  disabled={roundsLoading || rounds.length === 0}
                  onChange={(e) => setRoundId(e.target.value || null)}
                >
                  {rounds.length === 0 ? <option value="">{t("params.noRound")}</option> : null}
                  {rounds.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              <AiCard projectId={projectId} templateId={template?.id ?? null} parameters={parameters} disabledReason={t("export.needPeriod")} />
              <div className="rep-states">
                <CheckField label={t("params.includeProvisional")} checked={includeProvisional} onChange={(e) => setIncludeProvisional(e.target.checked)} />
                {!includeProvisional ? (
                  <StatusTag tone="success">{t("params.validatedOnly")}</StatusTag>
                ) : (
                  <p className="small">
                    <StateTag state="provisional" /> {t("params.provisionalWarning", { percent: share === null ? "-" : `${Math.round(share * 100)} %` })}
                  </p>
                )}
              </div>
              <div className="rep-more">
                <Button size="sm" disabled={Boolean(whyNot) || !hasFormat("xlsx") || exportMutation.isPending} aria-describedby="rep-why" onClick={() => exportMutation.mutate("xlsx")}>
                  {t("export.xlsx")}
                </Button>
                <Button size="sm" disabled={!runsReport} onClick={() => setHistory(true)}>
                  {t("versions.open")}
                </Button>
              </div>
            </section>

            <ul className="rep-secs" aria-label={t("sections.title")}>
              {sectionItems.map((s, i) => (
                <li key={s.key}>
                  <button type="button" aria-current={s.key === currentSection?.key} onClick={() => setSection(s.key)}>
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
          </div>

          <div className="rep-main">
            {previewReady && previewReport && currentSection ? (
              <ReportPreview
                key={`${previewReport}-${currentSection.key}`}
                reportId={previewReport}
                section={currentSection.key}
                title={currentSection.title}
                provisional={includeProvisional}
                page={sectionItems.findIndex((s) => s.key === currentSection.key) + 1}
                total={sectionItems.length}
              />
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
        </div>
      )}

      {history ? <VersionHistory runs={runList} onClose={() => setHistory(false)} /> : null}
    </section>
  );
}
