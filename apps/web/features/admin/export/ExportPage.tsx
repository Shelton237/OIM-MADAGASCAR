"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EXPORT_TRIGGERS, type ExportMappingInput, type ExportTrigger } from "@mdp/shared";
import { useCan } from "@/features/shell/auth/SessionProvider";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { STATE_LABEL_KEY } from "@/features/shell/lib/states";
import { Button } from "@/features/shell/ui/Button";
import { ConfirmDialog } from "@/features/shell/ui/ConfirmDialog";
import { CheckField, FormError, SelectField, TextField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { StatusTag, type Tone } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import { apiUrl } from "@/features/shell/lib/api";
import { useDateTime } from "../common";
import { adminErrorMessage } from "../errors";
import { outboundErrorMessage } from "../privacy/outbound";
import { createJob, fetchJobs, fetchMappings, fetchTargets, jobPeriodLabel, readImportSummary, retryJob, saveMappings, updateTarget, type ExportJob, type ExportTarget } from "./api";

const JOB_TONE: Record<ExportJob["status"], Tone> = {
  queued: "neutral",
  running: "info",
  succeeded: "success",
  partial: "warning",
  failed: "danger",
  dry_run: "info",
  retry_wait: "warning",
  refused: "danger",
};

/** DHIS2 import summary of a job (R-DH-3), then its error when there is one. */
function JobSummary({ job }: { job: ExportJob }) {
  const t = useTranslations("adm.export");
  const view = readImportSummary(job.summary);
  let text: string | null = null;
  if (view?.kind === "counts") {
    text = t("summary.counts", { imported: view.imported, updated: view.updated, ignored: view.ignored, deleted: view.deleted });
    if (view.conflicts > 0) text = `${text} · ${t("summary.conflicts", { count: view.conflicts })}`;
  } else if (view?.kind === "dryRun") {
    text = t("summary.dryRun", { count: view.points });
  } else if (view?.kind === "unchanged") {
    text = t("summary.unchanged", { count: view.count });
  }
  if (!text && !job.error) return <>-</>;
  return (
    <>
      {text ? <div>{text}</div> : null}
      {job.error ? <div className="tiny">{job.error}</div> : null}
    </>
  );
}

function MappingEditor({ target }: { target: ExportTarget }) {
  const t = useTranslations("adm.export");
  const te = useTranslations("adm.errors");
  const tc = useTranslations("common");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [rows, setRows] = useState<ExportMappingInput[] | null>(null);
  const [dirty, setDirty] = useState(false);

  const mappings = useQuery({ queryKey: ["admin", "export", "mappings", target.id], queryFn: ({ signal }) => fetchMappings(target.id, signal) });
  useEffect(() => {
    if (mappings.data && rows === null) setRows(mappings.data.mappings);
  }, [mappings.data, rows]);

  const save = useMutation({
    mutationFn: (m: ExportMappingInput[]) => saveMappings(target.id, m),
    onSuccess: async () => {
      setDirty(false);
      notify(te("savedLogged"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "export", "mappings", target.id] });
    },
    onError: (e) => notify(adminErrorMessage(te, e), "error"),
  });

  if (mappings.isPending || rows === null) return mappings.isError ? <ErrorState message={adminErrorMessage(te, mappings.error)} onRetry={() => mappings.refetch()} /> : <LoadingState rows={2} />;

  const change = (i: number, patch: Partial<ExportMappingInput>) => {
    setRows(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
    setDirty(true);
  };
  const incomplete = rows.some((r) => !r.indicatorCode.trim() || !r.targetElement.trim());

  return (
    <div>
      <h4>{t("mapping")}</h4>
      {rows.length === 0 ? <p className="small">{t("noMapping")}</p> : null}
      {rows.map((r, i) => (
        <div key={i} className="adm-inline-form">
          <TextField label={t("indicatorCode")} value={r.indicatorCode} onChange={(e) => change(i, { indicatorCode: e.target.value })} />
          <TextField label={t("targetElement")} value={r.targetElement} onChange={(e) => change(i, { targetElement: e.target.value })} />
          <CheckField label={t("mappingEnabled")} checked={r.enabled} onChange={(e) => change(i, { enabled: e.target.checked })} />
          <Button
            size="sm"
            aria-label={t("removeMapping", { code: r.indicatorCode || String(i + 1) })}
            onClick={() => {
              setRows(rows.filter((_, idx) => idx !== i));
              setDirty(true);
            }}
          >
            {t("remove")}
          </Button>
        </div>
      ))}
      <div className="rep-toolbar">
        <Button
          size="sm"
          onClick={() => {
            setRows([...rows, { indicatorCode: "", targetElement: "", targetOptions: {}, transform: { scale: 1, integer: false }, enabled: true }]);
            setDirty(true);
          }}
        >
          {t("addMapping")}
        </Button>
        <Button size="sm" variant="primary" disabled={!dirty || incomplete || save.isPending} onClick={() => save.mutate(rows)}>
          {tc("save")}
        </Button>
      </div>
    </div>
  );
}

function Jobs({ target }: { target: ExportTarget }) {
  const t = useTranslations("adm.export");
  const te = useTranslations("adm.errors");
  const dt = useDateTime();
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const jobs = useQuery({
    queryKey: ["admin", "export", "jobs", target.id],
    queryFn: ({ signal }) => fetchJobs(target.id, signal),
    refetchInterval: (q) => (q.state.data?.items.some((j) => j.status === "queued" || j.status === "running") ? 3000 : false),
  });
  const retry = useMutation({
    mutationFn: retryJob,
    onSuccess: async () => {
      notify(t("retried"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "export", "jobs", target.id] });
    },
    onError: (e) => notify(adminErrorMessage(te, e), "error"),
  });

  if (jobs.isPending) return <LoadingState rows={2} />;
  if (jobs.isError) return <ErrorState message={adminErrorMessage(te, jobs.error)} onRetry={() => jobs.refetch()} />;
  if (jobs.data.items.length === 0) return <EmptyState>{t("noJobs")}</EmptyState>;
  return (
    <div className="ui-tablewrap">
      <table className="ui-table">
        <caption className="sr-only">{t("jobs")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("col.when")}</th>
            <th scope="col">{t("col.period")}</th>
            <th scope="col">{t("col.mode")}</th>
            <th scope="col">{t("col.result")}</th>
            <th scope="col" className="hide-narrow">
              {t("importSummary")}
            </th>
            <th scope="col">
              <span className="sr-only">{t("col.actions")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {jobs.data.items.map((j) => {
            const period = jobPeriodLabel(j);
            return (
              <tr key={j.id}>
                <td>{dt(j.createdAt)}</td>
                <td>{period || "-"}</td>
                <td>{t(`mode.${j.mode}`)}</td>
                <td>
                  <StatusTag tone={JOB_TONE[j.status]}>{t(`jobStatus.${j.status}`)}</StatusTag>
                  {j.rowCount !== null ? <div className="tiny">{t("rows", { count: j.rowCount })}</div> : null}
                </td>
                <td className="hide-narrow">
                  <JobSummary job={j} />
                </td>
                <td>
                  {j.status === "failed" || j.status === "partial" ? (
                    <Button size="sm" aria-label={t("retryLabel", { period })} disabled={retry.isPending} onClick={() => retry.mutate(j.id)}>
                      {t("retry")}
                    </Button>
                  ) : null}
                  {j.status === "dry_run" ? (
                    <a className="ui-btn" data-variant="secondary" data-size="sm" href={apiUrl(`/export-jobs/${j.id}/payload`, { download: 1 }, "integrations")} download aria-label={t("downloadPayloadLabel", { period })}>
                      {t("downloadPayload")}
                    </a>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function TargetCard({ target }: { target: ExportTarget }) {
  const t = useTranslations("adm.export");
  const te = useTranslations("adm.errors");
  const ts = useTranslations("state");
  const to = useTranslations("privacy.outbound");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const { projectId } = useProjectContext();
  const [label, setLabel] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [confirmLive, setConfirmLive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const patch = useMutation({
    mutationFn: (body: Parameters<typeof updateTarget>[1]) => updateTarget(target.id, body),
    onSuccess: async () => {
      notify(te("savedLogged"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "export", "targets"] });
    },
    onError: (e) => notify(outboundErrorMessage(to, e) ?? adminErrorMessage(te, e), "error"),
  });
  const run = useMutation({
    mutationFn: (mode: "dry_run" | "live") =>
      createJob({ targetId: target.id, projectId: projectId as string, period: { start, end, label: label.trim(), type: "custom" }, mode }),
    onSuccess: async (_d, mode) => {
      setConfirmLive(false);
      setError(null);
      notify(mode === "dry_run" ? t("dryRunStarted") : t("sendStarted"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "export", "jobs", target.id] });
    },
    onError: (e) => setError(adminErrorMessage(te, e)),
  });

  const ready = Boolean(projectId && label.trim() && start && end && end >= start);

  return (
    <section className="ui-card" aria-labelledby={`tgt-${target.id}`}>
      <div className="adm-section-head">
        <h2 id={`tgt-${target.id}`}>{target.name}</h2>
        <StatusTag tone={target.enabled ? "success" : "neutral"}>{target.enabled ? t("enabled") : t("disabled")}</StatusTag>
        {!target.liveEnabled ? <StatusTag tone="warning">{t("pending")}</StatusTag> : null}
      </div>
      <dl className="adm-kv">
        <dt>{t("kind")}</dt>
        <dd>{t(`kindName.${target.kind}`)}</dd>
        <dt>{t("states")}</dt>
        <dd>{target.exportableStates.map((s) => ts(STATE_LABEL_KEY[s])).join(", ")}</dd>
        <dt>{t("secret")}</dt>
        <dd>{target.secretSet ? (target.secretHint ? t("secretSaved", { last4: target.secretHint }) : t("secretSavedNoHint")) : t("secretNone")}</dd>
      </dl>
      <div className="adm-inline-form">
        <SelectField label={t("trigger")} value={target.trigger} disabled={patch.isPending} onChange={(e) => patch.mutate({ trigger: e.target.value as ExportTrigger })}>
          {EXPORT_TRIGGERS.map((x) => (
            <option key={x} value={x}>
              {t(`triggerOption.${x}`)}
            </option>
          ))}
        </SelectField>
        <CheckField label={t("liveEnabled")} checked={target.liveEnabled} disabled={patch.isPending} onChange={(e) => patch.mutate({ liveEnabled: e.target.checked })} />
      </div>
      {!target.liveEnabled ? <p className="small">{t("pendingNote")}</p> : null}

      <MappingEditor target={target} />

      <h4>{t("run")}</h4>
      <div className="adm-inline-form">
        <TextField label={t("period")} value={label} onChange={(e) => setLabel(e.target.value)} />
        <TextField label={t("start")} type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        <TextField label={t("end")} type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} />
        <Button disabled={!ready || run.isPending} onClick={() => run.mutate("dry_run")}>
          {t("dryRun")}
        </Button>
        <Button variant="primary" disabled={!ready || !target.liveEnabled || !target.enabled || run.isPending} aria-describedby={target.liveEnabled ? undefined : `why-${target.id}`} onClick={() => setConfirmLive(true)}>
          {t("sendNow")}
        </Button>
      </div>
      {!target.liveEnabled ? (
        <span id={`why-${target.id}`} className="tiny">
          {t("sendDisabled")}
        </span>
      ) : null}
      {!projectId ? <p className="small">{t("needProject")}</p> : null}
      {error && !confirmLive ? <FormError>{error}</FormError> : null}

      <h4>{t("jobs")}</h4>
      <Jobs target={target} />

      {confirmLive ? (
        <ConfirmDialog title={t("confirmSendTitle")} confirmLabel={t("sendNow")} busy={run.isPending} error={error} onCancel={() => setConfirmLive(false)} onConfirm={() => run.mutate("live")}>
          {t("confirmSend", { target: target.name, period: label })}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

/** Outbound export targets, mapping, dry run and transfer log (R-IO-1 to R-IO-5). Only exportable states are sent (R-VW-4). */
export function ExportPage() {
  const t = useTranslations("adm.export");
  const te = useTranslations("adm.errors");
  const allowed = useCan("connector:manage");
  const targets = useQuery({ queryKey: ["admin", "export", "targets"], queryFn: ({ signal }) => fetchTargets(signal), enabled: allowed });

  if (!allowed) return <ErrorState message={te("forbidden")} />;
  return (
    <section aria-labelledby="exp-title" className="adm-grid">
      <h1 id="exp-title">{t("title")}</h1>
      <p className="small">{t("note")}</p>
      {targets.isPending ? (
        <LoadingState />
      ) : targets.isError ? (
        <ErrorState message={adminErrorMessage(te, targets.error)} onRetry={() => targets.refetch()} />
      ) : targets.data.items.length === 0 ? (
        <EmptyState>{t("none")}</EmptyState>
      ) : (
        targets.data.items.map((x) => <TargetCard key={x.id} target={x} />)
      )}
      <p className="tiny">{t("midas")}</p>
    </section>
  );
}
