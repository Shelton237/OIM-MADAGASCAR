"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/features/shell/lib/api";
import { STATE_LABEL_KEY } from "@/features/shell/lib/states";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { CheckField, FormError, SelectField, TextField } from "@/features/shell/ui/Fields";
import { ErrorState } from "@/features/shell/ui/States";
import { useToast } from "@/features/shell/ui/Toast";
import {
  BATCH_INITIAL_STATES,
  BATCH_PERIODS,
  BATCH_SPLITS,
  fetchBatching,
  runBatching,
  updateBatchingRule,
  type BatchingRule,
} from "./api";
import { workflowErrorMessage } from "./errors";

/** Tokens of the batch code pattern (batchingRuleSchema of @mdp/db); shown as help, never translated. */
const LABEL_TOKENS = ["{project}", "{period}", "{split}", "{start}", "{end}"];

/** No panel for callers the server refuses (no dataset:manage) or when the endpoint is unknown. */
function hidden(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 403 || error.status === 404);
}

/**
 * Automatic batching of the project (docs/api/workflow.md "Automatic batching"): number of submissions in no batch,
 * "Regrouper maintenant" and the rule. Shown only to callers the server lets manage batches; the rule can be changed by
 * those holding workflow:configure (the server says so in `canConfigure` and checks it again on save).
 */
export function BatchingPanel({ projectId }: { projectId: string }) {
  const t = useTranslations("val.batching");
  const te = useTranslations("val.errors");
  const ts = useTranslations("state");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const status = useQuery({
    queryKey: ["workflow", "batching", projectId],
    queryFn: ({ signal }) => fetchBatching(projectId, signal),
    // A refusal (403) is an answer, not a failure; other errors offer "Réessayer".
    retry: false,
  });

  const run = useMutation({
    mutationFn: () => runBatching(projectId),
    onSuccess: async (res) => {
      setError(null);
      notify(t("done", { attached: res.attached, created: res.created.length }));
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["workflow"] }), queryClient.invalidateQueries({ queryKey: ["audit"] })]);
    },
    onError: (e) => setError(workflowErrorMessage(te, e)),
  });

  if (status.isPending) return null;
  if (status.isError) {
    if (hidden(status.error)) return null;
    return (
      <section className="ui-card" aria-label={t("title")}>
        <ErrorState message={t("error")} onRetry={() => status.refetch()} />
      </section>
    );
  }

  const { rule, unbatched, canConfigure } = status.data;
  return (
    <section className="ui-card" aria-labelledby="val-batching-title">
      <div className="val-card-head">
        <h2 id="val-batching-title">{t("title")}</h2>
      </div>
      <p aria-live="polite">
        <strong>{t("unbatched", { count: unbatched })}</strong>
      </p>
      {unbatched > 0 ? <p className="small">{t("unbatchedHelp")}</p> : null}
      <p className="small">
        {t("ruleSummary", {
          period: t(`period.${rule.period}`),
          split: t(`split.${rule.splitBy}`),
          state: ts(STATE_LABEL_KEY[rule.initialState]),
          timezone: rule.timezone,
        })}
      </p>
      <p className="small">{rule.autoCreate ? t("auto.on") : t("auto.off")}</p>
      <p className="small faint">{t("followUp")}</p>
      <div className="val-actions" role="group" aria-label={t("actions")}>
        <Button variant="primary" disabled={run.isPending || unbatched === 0} aria-busy={run.isPending} onClick={() => run.mutate()}>
          {run.isPending ? t("running") : t("run")}
        </Button>
        {canConfigure ? <Button onClick={() => setEditing(true)}>{t("edit")}</Button> : null}
      </div>
      {error ? <FormError>{error}</FormError> : null}
      {editing ? (
        <RuleDialog
          projectId={projectId}
          rule={rule}
          onClose={() => setEditing(false)}
          onSaved={async () => {
            setEditing(false);
            notify(t("form.saved"));
            await Promise.all([queryClient.invalidateQueries({ queryKey: ["workflow", "batching", projectId] }), queryClient.invalidateQueries({ queryKey: ["audit"] })]);
          }}
        />
      ) : null}
    </section>
  );
}

/** Rule fields named by a 422 answer (`details: [{ path, message }]`). */
function invalidFields(error: unknown): Set<string> {
  const out = new Set<string>();
  if (!(error instanceof ApiError) || error.code !== "validation_failed" || !Array.isArray(error.details)) return out;
  for (const d of error.details as { path?: unknown }[]) {
    const field = Array.isArray(d.path) ? d.path[0] : undefined;
    if (typeof field === "string") out.add(field);
  }
  return out;
}

function RuleDialog({ projectId, rule, onClose, onSaved }: { projectId: string; rule: BatchingRule; onClose: () => void; onSaved: () => Promise<void> }) {
  const t = useTranslations("val.batching");
  const te = useTranslations("val.errors");
  const ts = useTranslations("state");
  const tc = useTranslations("common");
  const [draft, setDraft] = useState<BatchingRule>(rule);
  const set = <K extends keyof BatchingRule>(key: K, value: BatchingRule[K]) => setDraft((d) => ({ ...d, [key]: value }));

  const save = useMutation({ mutationFn: (next: BatchingRule) => updateBatchingRule(projectId, next), onSuccess: onSaved });
  const invalid = invalidFields(save.error);
  const fieldError = (key: keyof BatchingRule) => (invalid.has(key) ? t(`form.invalid.${key}`) : null);

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate({ ...draft, timezone: draft.timezone.trim(), labelPattern: draft.labelPattern.trim() });
  }

  return (
    <Dialog title={t("form.title")} onClose={onClose} hideClose>
      <form onSubmit={submit} noValidate>
        {save.isError ? <FormError>{invalid.size ? t("form.invalidRule") : workflowErrorMessage(te, save.error)}</FormError> : null}
        <SelectField label={t("form.period")} value={draft.period} onChange={(e) => set("period", e.target.value as BatchingRule["period"])} error={fieldError("period")}>
          {BATCH_PERIODS.map((p) => (
            <option key={p} value={p}>
              {t(`form.periodOption.${p}`)}
            </option>
          ))}
        </SelectField>
        <SelectField label={t("form.split")} value={draft.splitBy} onChange={(e) => set("splitBy", e.target.value as BatchingRule["splitBy"])} error={fieldError("splitBy")}>
          {BATCH_SPLITS.map((s) => (
            <option key={s} value={s}>
              {t(`form.splitOption.${s}`)}
            </option>
          ))}
        </SelectField>
        <TextField
          label={t("form.timezone")}
          help={t("form.timezoneHelp")}
          value={draft.timezone}
          onChange={(e) => set("timezone", e.target.value)}
          error={fieldError("timezone")}
          autoComplete="off"
          spellCheck={false}
          required
        />
        <SelectField
          label={t("form.initialState")}
          value={draft.initialState}
          onChange={(e) => set("initialState", e.target.value as BatchingRule["initialState"])}
          error={fieldError("initialState")}
        >
          {BATCH_INITIAL_STATES.map((s) => (
            <option key={s} value={s}>
              {ts(STATE_LABEL_KEY[s])}
            </option>
          ))}
        </SelectField>
        <TextField
          label={t("form.labelPattern")}
          help={t("form.labelPatternHelp", { tokens: LABEL_TOKENS.join(", ") })}
          value={draft.labelPattern}
          onChange={(e) => set("labelPattern", e.target.value)}
          error={fieldError("labelPattern")}
          autoComplete="off"
          spellCheck={false}
          required
        />
        <CheckField label={t("form.auto")} checked={draft.autoCreate} onChange={(e) => set("autoCreate", e.target.checked)} />
        <div className="ui-dialog-actions">
          <Button onClick={onClose} disabled={save.isPending}>
            {tc("cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={save.isPending} aria-busy={save.isPending}>
            {tc("save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
