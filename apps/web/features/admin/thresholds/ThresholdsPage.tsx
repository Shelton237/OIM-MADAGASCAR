"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { recipientLabel, type ThresholdView } from "@mdp/shared";
import { useProjectContext } from "@/features/shell/context/ProjectContext";
import { NoProjectState } from "@/features/shell/components/NoProjectState";
import { useProjectCan } from "@/features/shell/context/useProjectCan";
import { Button, IconButton } from "@/features/shell/ui/Button";
import { EditGlyph, PauseGlyph, PlayGlyph, TrashGlyph } from "@/features/shell/ui/Glyph";
import { ConfirmDialog } from "@/features/shell/ui/ConfirmDialog";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { StatusTag } from "@/features/shell/ui/Tags";
import { Tabs } from "@/features/shell/ui/Tabs";
import { useToast } from "@/features/shell/ui/Toast";
import { useDateTime } from "../common";
import { adminErrorMessage } from "../errors";
import { acknowledge, deleteThreshold, fetchAlerts, fetchThresholds, updateThreshold } from "./api";
import { ThresholdDialog } from "./ThresholdDialog";

function RuleText({ rule }: { rule: ThresholdView["rule"] }) {
  const t = useTranslations("adm.thr");
  return rule.type === "absolute"
    ? t("type.absolute", { value: rule.value, days: rule.windowDays })
    : t("type.relative", { percent: rule.percent, days: rule.days });
}

function ThresholdList({ projectId }: { projectId: string }) {
  const t = useTranslations("adm.thr");
  const te = useTranslations("adm.errors");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const canManage = useProjectCan("threshold:manage", projectId);
  const [editing, setEditing] = useState<ThresholdView | "new" | null>(null);
  const [removing, setRemoving] = useState<ThresholdView | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const list = useQuery({ queryKey: ["admin", "thresholds", projectId], queryFn: ({ signal }) => fetchThresholds(projectId, signal) });
  const remove = useMutation({
    mutationFn: (id: string) => deleteThreshold(id),
    onSuccess: async () => {
      setRemoving(null);
      notify(te("savedLogged"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "thresholds"] });
    },
    onError: (e) => setRemoveError(adminErrorMessage(te, e)),
  });
  const toggle = useMutation({
    mutationFn: ({ th, enabled }: { th: ThresholdView; enabled: boolean }) => updateThreshold(th.id, { enabled }),
    onSuccess: async () => {
      notify(te("savedLogged"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "thresholds"] });
    },
    onError: (e) => notify(adminErrorMessage(te, e), "error"),
  });

  return (
    <>
      <div className="adm-section-head">
        <p className="small">{t("note")}</p>
        {canManage ? (
          <Button variant="primary" onClick={() => setEditing("new")}>
            {t("add")}
          </Button>
        ) : null}
      </div>
      {list.isPending ? (
        <LoadingState />
      ) : list.isError ? (
        <ErrorState message={adminErrorMessage(te, list.error)} error={list.error} onRetry={() => list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <EmptyState action={canManage ? <Button onClick={() => setEditing("new")}>{t("add")}</Button> : undefined}>{t("empty")}</EmptyState>
      ) : (
        <div className="ui-tablewrap">
          <table className="ui-table">
            <caption className="sr-only">{t("title")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("col.indicator")}</th>
                <th scope="col">{t("col.rule")}</th>
                <th scope="col" className="hide-narrow">
                  {t("col.scope")}
                </th>
                <th scope="col" className="hide-narrow">
                  {t("col.recipients")}
                </th>
                <th scope="col">{t("col.state")}</th>
                <th scope="col">
                  <span className="sr-only">{t("col.actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((th) => (
                <tr key={th.id}>
                  <td>
                    <strong>{th.name}</strong>
                    <br />
                    <span className="tiny">{th.indicatorCode}</span>
                  </td>
                  <td>
                    <RuleText rule={th.rule} />
                  </td>
                  <td className="hide-narrow">{t(`levelOption.${th.targetLevel}`)}</td>
                  <td className="hide-narrow">{th.recipients.map((r) => recipientLabel(r)).join(", ") || "-"}</td>
                  <td>
                    <StatusTag tone={th.enabled ? "success" : "neutral"}>{th.enabled ? t("on") : t("off")}</StatusTag>
                    {th.severity === "critical" ? <StatusTag tone="danger">{t("severityOption.critical")}</StatusTag> : null}
                  </td>
                  <td>
                    {canManage ? (
                      <div className="actions ui-btngroup">
                        <IconButton label={t("editLabel", { name: th.name })} onClick={() => setEditing(th)}>
                          <EditGlyph size={16} />
                        </IconButton>
                        <IconButton label={t("toggleLabel", { name: th.name })} disabled={toggle.isPending} onClick={() => toggle.mutate({ th, enabled: !th.enabled })}>
                          {th.enabled ? <PauseGlyph size={16} /> : <PlayGlyph size={16} />}
                        </IconButton>
                        <IconButton
                          variant="danger"
                          label={t("deleteLabel", { name: th.name })}
                          onClick={() => {
                            setRemoveError(null);
                            setRemoving(th);
                          }}
                        >
                          <TrashGlyph size={16} />
                        </IconButton>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing ? <ThresholdDialog projectId={projectId} threshold={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} /> : null}
      {removing ? (
        <ConfirmDialog
          title={t("deleteTitle")}
          confirmLabel={t("delete")}
          danger
          busy={remove.isPending}
          error={removeError}
          onCancel={() => setRemoving(null)}
          onConfirm={() => remove.mutate(removing.id)}
        >
          {t("deleteBody", { name: removing.name })}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

function AlertHistory({ projectId }: { projectId: string }) {
  const t = useTranslations("adm.thr");
  const te = useTranslations("adm.errors");
  const dt = useDateTime();
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [onlyActive, setOnlyActive] = useState(false);
  const alerts = useQuery({ queryKey: ["admin", "alerts", projectId, onlyActive], queryFn: ({ signal }) => fetchAlerts(projectId, onlyActive ? "active" : "all", 50, 0, signal) });
  const ack = useMutation({
    mutationFn: (id: string) => acknowledge(id),
    onSuccess: async () => {
      notify(t("acknowledged"));
      await queryClient.invalidateQueries({ queryKey: ["admin", "alerts"] });
      await queryClient.invalidateQueries({ queryKey: ["alerts"] });
    },
    onError: (e) => notify(adminErrorMessage(te, e), "error"),
  });

  return (
    <>
      <label className="ui-check">
        <input type="checkbox" checked={onlyActive} onChange={(e) => setOnlyActive(e.target.checked)} />
        <span>{t("onlyActive")}</span>
      </label>
      {alerts.isPending ? (
        <LoadingState />
      ) : alerts.isError ? (
        <ErrorState message={adminErrorMessage(te, alerts.error)} error={alerts.error} onRetry={() => alerts.refetch()} />
      ) : alerts.data.items.length === 0 ? (
        <EmptyState>{t("alertsEmpty")}</EmptyState>
      ) : (
        <div className="ui-tablewrap">
          <table className="ui-table">
            <caption className="sr-only">{t("history")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("alertCol.alert")}</th>
                <th scope="col">{t("alertCol.raised")}</th>
                <th scope="col">{t("alertCol.status")}</th>
                <th scope="col" className="hide-narrow">
                  {t("alertCol.ack")}
                </th>
                <th scope="col">
                  <span className="sr-only">{t("col.actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {alerts.data.items.map((a) => {
                const title = a.targetName ? `${a.thresholdName} - ${a.targetName}` : a.thresholdName;
                return (
                  <tr key={a.id}>
                    <td>
                      <strong>{title}</strong>
                      {a.changePct !== null ? <div className="tiny">{t("change", { percent: Math.round(a.changePct) })}</div> : null}
                    </td>
                    <td>{dt(a.raisedAt)}</td>
                    <td>
                      <StatusTag tone={a.status === "open" ? (a.severity === "critical" ? "danger" : "warning") : a.status === "acknowledged" ? "info" : "success"}>
                        {t(`status.${a.status}`)}
                      </StatusTag>
                    </td>
                    <td className="hide-narrow">{a.acknowledgedAt ? `${dt(a.acknowledgedAt)} · ${a.acknowledgedBy?.name ?? a.acknowledgedBy?.email ?? ""}` : "-"}</td>
                    <td>
                      {a.status === "open" ? (
                        <Button size="sm" aria-label={t("ackLabel", { title })} disabled={ack.isPending} onClick={() => ack.mutate(a.id)}>
                          {t("ack")}
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** Thresholds and alert history of the project selected in the context bar (R-AL-1 to R-AL-8). */
export function ThresholdsPage() {
  const t = useTranslations("adm.thr");
  const params = useSearchParams();
  const { projectId, project, projectsLoading } = useProjectContext();
  const [tab, setTab] = useState<"rules" | "alerts">(params.get("tab") === "alerts" ? "alerts" : "rules");

  return (
    <section aria-labelledby="thr-title">
      <h1 id="thr-title">{t("title")}</h1>
      {project ? <p className="small">{t("forProject", { project: project.name })}</p> : null}
      {projectsLoading ? (
        <LoadingState rows={2} />
      ) : !projectId ? (
        <NoProjectState />
      ) : (
        <Tabs
          label={t("tabs")}
          value={tab}
          onChange={setTab}
          tabs={[
            { id: "rules", label: t("rules") },
            { id: "alerts", label: t("history") },
          ]}
        >
          {tab === "rules" ? <ThresholdList projectId={projectId} /> : <AlertHistory projectId={projectId} />}
        </Tabs>
      )}
    </section>
  );
}
