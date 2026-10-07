"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_EXPORTABLE_STATES, DATASET_STATES, isExportableState, type ReportFormat } from "@mdp/shared";
import { DataStateBanner } from "@/features/shell/components/DataStateBanner";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { useProjectCan } from "@/features/shell/context/useProjectCan";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { CheckField, FormError, SelectField, TextField } from "@/features/shell/ui/Fields";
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

const TAG_TONE = { generated: "success", template: "info", manual: "warning" } as const;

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
 * Reports screen (docs/design/05-rapports.md): template, period and project, deterministic generation to Word or
 * Excel, version history and the optional, per-project AI narrative. Nothing here publishes data (section 16).
 */
export function ReportsPage() {
  const t = useTranslations("rep");
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const { project, projectId, projectsLoading, rounds, roundId } = useProjectContext();
  const canDraft = useProjectCan("report:draft", projectId);

  const [templateId, setTemplateId] = useState("");
  const [label, setLabel] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [includeProvisional, setIncludeProvisional] = useState(false);
  const [reportIds, setReportIds] = useState<Record<string, string>>({});
  const [activeReport, setActiveReport] = useState<string | null>(null);
  const [section, setSection] = useState<string | null>(null);
  const [history, setHistory] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const announced = useRef<Set<string>>(new Set());

  const templates = useQuery({ queryKey: ["reports", "templates", projectId], queryFn: ({ signal }) => fetchTemplates(projectId, signal), enabled: Boolean(projectId) });
  const list = useMemo(() => (templates.data?.items ?? []).filter((x) => x.active), [templates.data]);
  const template: ReportTemplate | undefined = list.find((x) => x.id === templateId) ?? list[0];

  // Round chosen in the context bar prefills the period label (one selector for the round, 05-rapports.md gap 12).
  useEffect(() => {
    const round = rounds.find((r) => r.id === roundId);
    if (round) setLabel(round.label);
  }, [roundId, rounds]);

  const workflowSummary = useQuery({ queryKey: ["workflow", "summary", projectId], queryFn: ({ signal }) => fetchSummary(projectId, signal), enabled: Boolean(projectId), retry: false });
  const share = provisionalShare(workflowSummary.data);

  const states = includeProvisional ? [...DATASET_STATES.filter((s) => s !== "ingested" && s !== "rejected")] : [...DEFAULT_EXPORTABLE_STATES];
  const parameters: ReportParametersBody | null =
    label.trim() && start && end && end >= start
      ? { period: { start, end, label: label.trim(), type: "custom" }, states, locale: "fr" }
      : null;

  const runs = useQuery({
    queryKey: ["reports", "runs", activeReport],
    queryFn: ({ signal }) => fetchRuns(activeReport as string, signal),
    enabled: Boolean(activeReport),
    refetchInterval: (q) => (q.state.data?.items.some((r) => r.status === "queued" || r.status === "running") ? 2000 : false),
  });
  const runList = runs.data?.items ?? [];
  const latest = runList[0];
  const generating = Boolean(latest && (latest.status === "queued" || latest.status === "running"));

  // Announce the end of a generation once.
  useEffect(() => {
    if (!latest || announced.current.has(latest.id)) return;
    if (latest.status === "succeeded") {
      announced.current.add(latest.id);
      notify(t("export.done", { name: latest.files[0]?.name ?? "" }));
    } else if (latest.status === "failed") {
      announced.current.add(latest.id);
      notify(t("export.error", { reason: latest.error ?? "-" }), "error");
    }
  }, [latest, notify, t]);

  const sections = useQuery({
    queryKey: ["reports", "sections", activeReport, latest?.id],
    queryFn: ({ signal }) => fetchSections(activeReport as string, signal),
    enabled: Boolean(activeReport) && latest?.status === "succeeded",
  });
  const sectionItems: ReportSection[] =
    sections.data?.items ??
    (template?.placeholders ?? []).map((p) => ({ key: p.key, title: p.title, kind: p.kind, hasData: true, aiDraftStatus: null }));
  const currentSection = sectionItems.find((s) => s.key === section) ?? sectionItems[0];

  const exportMutation = useMutation({
    mutationFn: async (format: ReportFormat) => {
      if (!projectId || !parameters) throw new Error("incomplete");
      const chosen = template && template.format === format ? template : list.find((x) => x.format === format);
      if (!chosen) throw new Error("no-template");
      let reportId = reportIds[chosen.id];
      if (!reportId) {
        const created = await createReport({ projectId, templateId: chosen.id, title: `${chosen.name} — ${parameters.period.label}`, parameters });
        reportId = created.id;
        setReportIds((m) => ({ ...m, [chosen.id]: reportId as string }));
      }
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
      <div className="adm-section-head">
        <div>
          <h1 id="rep-title">{t("title")}</h1>
          <p className="small">{t("subtitle")}</p>
        </div>
        <div className="rep-toolbar">
          <Button variant="primary" disabled={Boolean(whyNot) || !hasFormat("docx") || exportMutation.isPending} aria-describedby="rep-why" onClick={() => exportMutation.mutate("docx")}>
            {t("export.docx")}
          </Button>
          <Button disabled={Boolean(whyNot) || !hasFormat("xlsx") || exportMutation.isPending} aria-describedby="rep-why" onClick={() => exportMutation.mutate("xlsx")}>
            {t("export.xlsx")}
          </Button>
          <Button disabled={!activeReport} onClick={() => setHistory(true)}>
            {t("versions.open")}
          </Button>
        </div>
      </div>
      <p id="rep-why" className="small" role="status">
        {generating ? t("export.running") : (whyNot ?? "")}
      </p>
      {error ? <FormError>{error}</FormError> : null}
      {latest?.status === "failed" ? <FormError>{t("export.error", { reason: latest.error ?? "-" })}</FormError> : null}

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
          <div className="rep-setup">
            <section className="ui-card" aria-labelledby="rep-params">
              <h3 id="rep-params">{t("params.title")}</h3>
              <SelectField label={t("params.template")} value={template?.id ?? ""} onChange={(e) => setTemplateId(e.target.value)}>
                {list.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} ({x.format.toUpperCase()})
                  </option>
                ))}
              </SelectField>
              <TextField label={t("params.project")} value={project?.name ?? ""} readOnly />
              <TextField label={t("params.round")} value={label} onChange={(e) => setLabel(e.target.value)} />
              <TextField label={t("params.start")} type="date" value={start} onChange={(e) => setStart(e.target.value)} />
              <TextField
                label={t("params.end")}
                type="date"
                value={end}
                min={start || undefined}
                error={start && end && end < start ? t("params.endBeforeStart") : null}
                onChange={(e) => setEnd(e.target.value)}
              />
              <fieldset className="rep-fieldset">
                <legend className="ui-label">{t("params.states")}</legend>
                <CheckField label={t("params.includeProvisional")} checked={includeProvisional} onChange={(e) => setIncludeProvisional(e.target.checked)} />
                {!includeProvisional ? (
                  <StatusTag tone="success">{t("params.validatedOnly")}</StatusTag>
                ) : (
                  <p className="small">
                    <StateTag state="provisional" /> {t("params.provisionalWarning", { percent: share === null ? "-" : `${Math.round(share * 100)} %` })}
                  </p>
                )}
              </fieldset>
            </section>

            {projectId ? <AiCard projectId={projectId} templateId={template?.id ?? null} parameters={parameters} disabledReason={t("export.needPeriod")} /> : null}

            <section className="ui-card" aria-labelledby="rep-sections">
              <h3 id="rep-sections">{t("sections.title")}</h3>
              <ul className="rep-sections">
                {sectionItems.map((s) => (
                  <li key={s.key}>
                    <button type="button" aria-current={s.key === currentSection?.key} onClick={() => setSection(s.key)}>
                      <span>{s.title}</span>
                      <span className="ui-tag" data-tone={TAG_TONE[s.kind]}>
                        {t(`section.${s.kind}`)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          </div>

          <div>
            {activeReport && latest?.status === "succeeded" && currentSection ? (
              <ReportPreview
                key={`${activeReport}-${currentSection.key}-${latest.id}`}
                reportId={activeReport}
                section={currentSection.key}
                title={currentSection.title}
                provisional={latest.parameters.states.some((s) => !isExportableState(s))}
                page={sectionItems.findIndex((s) => s.key === currentSection.key) + 1}
                total={sectionItems.length}
              />
            ) : (
              <EmptyState>{generating ? t("export.running") : t("preview.generateFirst")}</EmptyState>
            )}
          </div>
        </div>
      )}

      {history ? <VersionHistory runs={runList} onClose={() => setHistory(false)} /> : null}
    </section>
  );
}
