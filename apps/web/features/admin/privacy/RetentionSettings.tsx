"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RETENTION_LIMITS, type RetentionPolicy } from "@mdp/shared";
import { Button } from "@/features/shell/ui/Button";
import { ConfirmDialog } from "@/features/shell/ui/ConfirmDialog";
import { CheckField, FormError, SelectField, TextField } from "@/features/shell/ui/Fields";
import { EmptyState, ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner, StatusTag } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import { useDateTime } from "../common";
import { adminErrorMessage } from "../errors";
import { eraseSubmission, fetchRetention, findSubmissions, parseSubmissionRef, saveRetention, type ProjectRetention, type SubmissionMatch } from "./retention-api";

type NumberKey = "supersededPayloadDays" | "aiLogDays" | "notificationDays";
const NUMBER_KEYS: NumberKey[] = ["supersededPayloadDays", "aiLogDays", "notificationDays"];

interface Form {
  supersededPayloadDays: string;
  aiLogDays: string;
  notificationDays: string;
  minimise: boolean;
  rawPayloadMonths: string;
}

const toForm = (p: RetentionPolicy): Form => ({
  supersededPayloadDays: String(p.supersededPayloadDays),
  aiLogDays: String(p.aiLogDays),
  notificationDays: String(p.notificationDays),
  minimise: p.rawPayloadMonths !== null,
  rawPayloadMonths: String(p.rawPayloadMonths ?? 24),
});

function outOfRange(key: keyof typeof RETENTION_LIMITS, raw: string): boolean {
  const n = Number(raw);
  return !Number.isInteger(n) || n < RETENTION_LIMITS[key][0] || n > RETENTION_LIMITS[key][1];
}

/** Retention per project (R-NF-14, law 2014-038). Every change is audited; shortening a delay erases data at the next purge. */
function RetentionPolicies() {
  const t = useTranslations("privacy.retention");
  const te = useTranslations("adm.errors");
  const tc = useTranslations("common");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [projectId, setProjectId] = useState<string | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const list = useQuery({ queryKey: ["admin", "retention"], queryFn: ({ signal }) => fetchRetention(signal) });
  const current: ProjectRetention | undefined = list.data?.items.find((i) => i.projectId === projectId) ?? list.data?.items[0];
  useEffect(() => {
    if (current && (form === null || projectId === null)) {
      setProjectId(current.projectId);
      setForm(toForm(current.policy));
    }
  }, [current, form, projectId]);

  const save = useMutation({
    mutationFn: (body: Parameters<typeof saveRetention>[0]) => saveRetention(body),
    onSuccess: async (saved) => {
      setError(null);
      setConfirm(false);
      notify(te("savedLogged"));
      setForm(toForm(saved.policy));
      await queryClient.invalidateQueries({ queryKey: ["admin", "retention"] });
    },
    onError: (e) => setError(adminErrorMessage(te, e)),
  });

  if (list.isPending) return <LoadingState rows={4} />;
  if (list.isError) return <ErrorState message={adminErrorMessage(te, list.error)} onRetry={() => list.refetch()} />;
  if (!current || !form) return <EmptyState>{t("noProject")}</EmptyState>;

  const invalid = NUMBER_KEYS.some((k) => outOfRange(k, form[k])) || (form.minimise && outOfRange("rawPayloadMonths", form.rawPayloadMonths));
  const policy = current.policy;
  const body = {
    projectId: current.projectId,
    supersededPayloadDays: Number(form.supersededPayloadDays),
    aiLogDays: Number(form.aiLogDays),
    notificationDays: Number(form.notificationDays),
    rawPayloadMonths: form.minimise ? Number(form.rawPayloadMonths) : null,
  };
  const changed =
    body.supersededPayloadDays !== policy.supersededPayloadDays ||
    body.aiLogDays !== policy.aiLogDays ||
    body.notificationDays !== policy.notificationDays ||
    body.rawPayloadMonths !== policy.rawPayloadMonths;
  // Turning on (or shortening) the minimisation of old payloads cannot be undone: ask first.
  const needsConfirm = body.rawPayloadMonths !== null && (policy.rawPayloadMonths === null || body.rawPayloadMonths < policy.rawPayloadMonths);

  return (
    <form
      className="ui-card"
      aria-labelledby="retention-title"
      onSubmit={(e) => {
        e.preventDefault();
        if (needsConfirm) setConfirm(true);
        else save.mutate(body);
      }}
    >
      <h2 id="retention-title">{t("title")}</h2>
      <p className="small">{t("intro")}</p>
      <Banner tone="warning">{t("warning")}</Banner>
      {error ? <FormError>{error}</FormError> : null}
      <SelectField
        label={t("project")}
        value={current.projectId}
        onChange={(e) => {
          const next = list.data?.items.find((i) => i.projectId === e.target.value);
          setProjectId(e.target.value);
          if (next) setForm(toForm(next.policy));
        }}
      >
        {list.data?.items.map((i) => (
          <option key={i.projectId} value={i.projectId}>
            {i.projectName}
          </option>
        ))}
      </SelectField>
      <p className="small">
        <StatusTag tone={current.isDefault ? "neutral" : "info"}>{current.isDefault ? t("defaults") : t("customised")}</StatusTag>
      </p>
      {current.isDefault ? (
        // No policy saved yet (ADR-0027): the deployment defaults apply until the data controller decides.
        <Banner tone="warning">
          {t("defaultPending", {
            months: policy.rawPayloadMonths === null ? t("defaultPendingKeep") : t("defaultPendingMonths", { months: policy.rawPayloadMonths }),
          })}
        </Banner>
      ) : null}
      {NUMBER_KEYS.map((k) => (
        <TextField
          key={k}
          label={t(`${k}`)}
          help={t(`${k}Help`)}
          type="number"
          min={RETENTION_LIMITS[k][0]}
          max={RETENTION_LIMITS[k][1]}
          value={form[k]}
          error={outOfRange(k, form[k]) ? t("range", { min: RETENTION_LIMITS[k][0], max: RETENTION_LIMITS[k][1] }) : null}
          onChange={(e) => setForm({ ...form, [k]: e.target.value })}
        />
      ))}
      <CheckField label={t("minimise")} checked={form.minimise} onChange={(e) => setForm({ ...form, minimise: e.target.checked })} />
      {form.minimise ? (
        <TextField
          label={t("rawPayloadMonths")}
          help={t("rawPayloadMonthsHelp")}
          type="number"
          min={RETENTION_LIMITS.rawPayloadMonths[0]}
          max={RETENTION_LIMITS.rawPayloadMonths[1]}
          value={form.rawPayloadMonths}
          error={outOfRange("rawPayloadMonths", form.rawPayloadMonths) ? t("range", { min: RETENTION_LIMITS.rawPayloadMonths[0], max: RETENTION_LIMITS.rawPayloadMonths[1] }) : null}
          onChange={(e) => setForm({ ...form, rawPayloadMonths: e.target.value })}
        />
      ) : null}
      <Button type="submit" variant="primary" disabled={!changed || invalid || save.isPending}>
        {tc("save")}
      </Button>
      {confirm ? (
        <ConfirmDialog title={t("confirmTitle")} confirmLabel={tc("save")} danger busy={save.isPending} error={error} onCancel={() => setConfirm(false)} onConfirm={() => save.mutate(body)}>
          {t("confirmMinimise", { months: body.rawPayloadMonths ?? 0, project: current.projectName })}
        </ConfirmDialog>
      ) : null}
    </form>
  );
}

/** Access and erasure request for one person (docs/runbooks/suppression-et-droit-acces.md). */
function EraseSubmission() {
  const t = useTranslations("privacy.erase");
  const te = useTranslations("adm.errors");
  const { notify } = useToast();
  const dateTime = useDateTime();
  const [text, setText] = useState("");
  const [ref, setRef] = useState<ReturnType<typeof parseSubmissionRef>>(null);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const found = useQuery({ queryKey: ["admin", "retention", "submissions", ref], queryFn: ({ signal }) => findSubmissions(ref!, signal), enabled: ref !== null, retry: false });
  const erase = useMutation({
    mutationFn: () => eraseSubmission({ ...ref!, reason: reason.trim() }),
    onSuccess: async (r) => {
      setConfirm(false);
      setError(null);
      setReason("");
      notify(t("done", { count: r.erased }));
      await found.refetch();
    },
    onError: (e) => setError(adminErrorMessage(te, e)),
  });

  const parsed = parseSubmissionRef(text);
  const items: SubmissionMatch[] = found.data?.items ?? [];
  const erasable = items.some((i) => i.payloadPurgeKind !== "erased");

  return (
    <section className="ui-card" aria-labelledby="erase-title">
      <h2 id="erase-title">{t("title")}</h2>
      <p className="small">{t("intro")}</p>
      <form
        className="adm-inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          setRef(parsed);
        }}
      >
        <TextField label={t("ref")} help={t("refHelp")} value={text} error={text.trim() && !parsed ? t("refInvalid") : null} onChange={(e) => setText(e.target.value)} />
        <Button type="submit" disabled={!parsed}>
          {t("search")}
        </Button>
      </form>
      {ref && found.isPending ? <LoadingState rows={2} /> : null}
      {ref && found.isError ? <ErrorState message={adminErrorMessage(te, found.error)} onRetry={() => found.refetch()} /> : null}
      {ref && found.isSuccess && items.length === 0 ? <p className="small">{t("none")}</p> : null}
      {items.length ? (
        <>
          <table className="ui-table">
            <caption className="sr-only">{t("tableCaption")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("form")}</th>
                <th scope="col">{t("submitted")}</th>
                <th scope="col">{t("revision")}</th>
                <th scope="col">{t("payload")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td>{i.formName}</td>
                  <td>{dateTime(i.submittedAt)}</td>
                  <td>{i.live ? t("live") : t("replaced")}</td>
                  <td>
                    <StatusTag tone={i.payloadPurgeKind === "erased" ? "success" : i.payloadPurgeKind === "minimised" ? "info" : "warning"}>
                      {i.payloadPurgeKind === "erased" ? t("erased") : i.payloadPurgeKind === "minimised" ? t("minimised") : t("kept")}
                    </StatusTag>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {erasable ? (
            <div className="adm-inline-form">
              <TextField label={t("reason")} help={t("reasonHelp")} value={reason} onChange={(e) => setReason(e.target.value)} />
              <Button variant="danger" disabled={reason.trim().length < 3 || erase.isPending} onClick={() => setConfirm(true)}>
                {t("erase")}
              </Button>
            </div>
          ) : null}
          <p className="tiny">{t("koboToo")}</p>
        </>
      ) : null}
      {confirm ? (
        <ConfirmDialog title={t("confirmTitle")} confirmLabel={t("erase")} danger busy={erase.isPending} error={error} onCancel={() => setConfirm(false)} onConfirm={() => erase.mutate()}>
          {t("confirm", { count: items.length })}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

export function RetentionSettings() {
  return (
    <>
      <RetentionPolicies />
      <EraseSubmission />
    </>
  );
}
