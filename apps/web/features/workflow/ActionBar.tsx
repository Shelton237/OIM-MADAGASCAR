"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/features/shell/ui/Button";
import { ConfirmDialog } from "@/features/shell/ui/ConfirmDialog";
import { Dialog } from "@/features/shell/ui/Dialog";
import { FormError, SelectField, TextField } from "@/features/shell/ui/Fields";
import { useToast } from "@/features/shell/ui/Toast";
import type { DataState } from "@/features/shell/lib/states";
import {
  recordRegionalDecision,
  regionalExportUrl,
  transitionDataset,
  type AllowedTransition,
  type DatasetDetail,
  type RegionalDecision,
  type RegionalDecisionBody,
} from "./api";
import { isConflict, workflowErrorMessage } from "./errors";
import { actionFor, needsConfirmation, REJECTION_REASONS, waitReasonFor, type ActionName } from "./transitions";

interface Offered {
  action: ActionName;
  to: DataState;
  requireReason: boolean;
}

const VARIANT: Record<ActionName, "primary" | "danger" | "secondary"> = {
  release: "secondary",
  submit: "primary",
  forward: "primary",
  validate: "primary",
  reject: "danger",
  restore: "secondary",
  publish: "primary",
  reopen: "secondary",
};

const TOAST: Partial<Record<ActionName, string>> = {
  submit: "submitted",
  forward: "forwarded",
  validate: "validated",
  reject: "rejected",
  publish: "published",
};

function offered(dataset: DatasetDetail): Offered[] {
  const list: Offered[] = [];
  for (const tr of dataset.allowedTransitions as AllowedTransition[]) {
    const action = actionFor(dataset.state, tr.to);
    if (action) list.push({ action, to: tr.to, requireReason: tr.requireReason });
  }
  return list;
}

function ReasonDialog({
  title,
  confirmLabel,
  danger,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  title: string;
  confirmLabel: string;
  danger?: boolean;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}) {
  const t = useTranslations("val.dialog.reason");
  const tr = useTranslations("val.reasons");
  const tc = useTranslations("common");
  const [choice, setChoice] = useState("");
  const [text, setText] = useState("");
  const [touched, setTouched] = useState(false);
  const textId = useId();
  const reason = [choice ? tr(choice) : "", text.trim()].filter(Boolean).join(" - ");
  const invalid = touched && !reason;

  return (
    <Dialog title={title} onClose={onCancel} hideClose>
      {error ? <FormError>{error}</FormError> : null}
      <SelectField label={t("choice")} value={choice} onChange={(e) => setChoice(e.target.value)}>
        <option value="">{t("choose")}</option>
        {REJECTION_REASONS.map((r) => (
          <option key={r} value={r}>
            {tr(r)}
          </option>
        ))}
      </SelectField>
      <div className="ui-field">
        <label className="ui-label" htmlFor={textId}>
          {t("label")}
        </label>
        <textarea
          id={textId}
          className="ui-input val-textarea"
          rows={4}
          value={text}
          required
          aria-required="true"
          aria-invalid={invalid ? true : undefined}
          data-autofocus
          onChange={(e) => setText(e.target.value)}
        />
        {invalid ? (
          <span className="ui-error">
            <span aria-hidden="true">!</span>
            <span>{t("required")}</span>
          </span>
        ) : null}
      </div>
      <div className="ui-dialog-actions">
        <Button onClick={onCancel} disabled={busy}>
          {tc("cancel")}
        </Button>
        <Button
          variant={danger ? "danger" : "primary"}
          disabled={busy}
          aria-busy={busy}
          onClick={() => {
            setTouched(true);
            if (reason) onConfirm(reason);
          }}
        >
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}

/**
 * External regional level (ADR-0025): the HQ reviewer or the project manager records what the regional team decided in
 * its own tool, with the reference of that decision. A rejection needs a reason.
 */
function RegionalDecisionDialog({
  code,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  code: string;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (body: Omit<RegionalDecisionBody, "expectedVersion">) => void;
}) {
  const t = useTranslations("val.regional");
  const tc = useTranslations("common");
  const [decision, setDecision] = useState<RegionalDecision>("validated");
  const [reference, setReference] = useState("");
  const [decidedAt, setDecidedAt] = useState("");
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const reasonId = useId();
  const referenceMissing = touched && !reference.trim();
  const reasonMissing = touched && decision === "rejected" && !reason.trim();

  return (
    <Dialog title={t("dialog.title", { id: code })} onClose={onCancel} hideClose>
      <p className="small">{t("dialog.body")}</p>
      {error ? <FormError>{error}</FormError> : null}
      <SelectField label={t("dialog.decision")} value={decision} onChange={(e) => setDecision(e.target.value as RegionalDecision)}>
        <option value="validated">{t("decision.validated")}</option>
        <option value="rejected">{t("decision.rejected")}</option>
      </SelectField>
      <TextField
        label={t("dialog.reference")}
        help={t("dialog.referenceHelp")}
        value={reference}
        required
        aria-required="true"
        aria-invalid={referenceMissing ? true : undefined}
        error={referenceMissing ? t("dialog.referenceRequired") : null}
        maxLength={200}
        data-autofocus
        onChange={(e) => setReference(e.target.value)}
      />
      <TextField label={t("dialog.decidedAt")} type="date" value={decidedAt} onChange={(e) => setDecidedAt(e.target.value)} />
      <div className="ui-field">
        <label className="ui-label" htmlFor={reasonId}>
          {decision === "rejected" ? t("dialog.reasonRequired") : t("dialog.reason")}
        </label>
        <textarea
          id={reasonId}
          className="ui-input val-textarea"
          rows={3}
          value={reason}
          required={decision === "rejected"}
          aria-required={decision === "rejected" ? "true" : undefined}
          aria-invalid={reasonMissing ? true : undefined}
          onChange={(e) => setReason(e.target.value)}
        />
        {reasonMissing ? (
          <span className="ui-error">
            <span aria-hidden="true">!</span>
            <span>{t("dialog.reasonMissing")}</span>
          </span>
        ) : null}
      </div>
      <div className="ui-dialog-actions">
        <Button onClick={onCancel} disabled={busy}>
          {tc("cancel")}
        </Button>
        <Button
          variant={decision === "rejected" ? "danger" : "primary"}
          disabled={busy}
          aria-busy={busy}
          onClick={() => {
            setTouched(true);
            if (!reference.trim() || (decision === "rejected" && !reason.trim())) return;
            onConfirm({
              decision,
              externalReference: reference.trim(),
              decidedAt: decidedAt || undefined,
              reason: reason.trim() || undefined,
            });
          }}
        >
          {t("record")}
        </Button>
      </div>
    </Dialog>
  );
}

/** Actions allowed by the server for this batch (R-VW-3, R-NF-11). Publishing never triggers an export (R-IO-3, R-IO-4). */
export function ActionBar({ dataset, onConflict }: { dataset: DatasetDetail; onConflict: () => void }) {
  const t = useTranslations("val");
  const te = useTranslations("val.errors");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [pending, setPending] = useState<Offered | null>(null);
  const [regional, setRegional] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const actions = offered(dataset);
  // External regional level (ADR-0025): hand-over file and decision record, offered by the server to the right roles.
  const external = dataset.state === "regional_review" && dataset.workflow?.regionalMode === "external";
  const regionalDecision = Boolean(external && dataset.regionalDecisionAllowed);
  const fourEyes = dataset.blockers.some((b) => b.code === "four_eyes");

  const run = useMutation({
    mutationFn: ({ to, reason }: { to: DataState; reason?: string }) =>
      transitionDataset(dataset.id, { to, reason, expectedVersion: dataset.version }),
    onSuccess: async (_data, vars) => {
      const action = actionFor(dataset.state, vars.to);
      setPending(null);
      setError(null);
      notify(t(`toast.${(action && TOAST[action]) ?? "updated"}`));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["workflow"] }),
        queryClient.invalidateQueries({ queryKey: ["audit"] }),
      ]);
    },
    onError: (e) => {
      if (isConflict(e)) onConflict();
      setError(workflowErrorMessage(te, e));
    },
  });

  const decide = useMutation({
    mutationFn: (body: Omit<RegionalDecisionBody, "expectedVersion">) => recordRegionalDecision(dataset.id, { ...body, expectedVersion: dataset.version }),
    onSuccess: async (_data, vars) => {
      setRegional(false);
      setError(null);
      notify(t(`toast.${vars.decision === "rejected" ? "rejected" : "validated"}`));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["workflow"] }),
        queryClient.invalidateQueries({ queryKey: ["audit"] }),
      ]);
    },
    onError: (e) => {
      if (isConflict(e)) onConflict();
      setError(workflowErrorMessage(te, e));
    },
  });

  function start(item: Offered) {
    setError(null);
    if (!needsConfirmation(item.action) && !item.requireReason) run.mutate({ to: item.to });
    else setPending(item);
  }

  const reasonDialog = pending && (pending.requireReason || pending.action === "reject" || pending.action === "reopen");

  return (
    <div className="val-actions" role="group" aria-label={t("actions.aria")}>
      {actions.length === 0 && !regionalDecision ? (
        <p className="small val-noaction" id={`why-${dataset.id}`}>
          {fourEyes ? t("action.fourEyes") : t("action.noneForRole")} <span className="faint">{t(`action.${waitReasonFor(dataset.state)}`)}</span>
        </p>
      ) : (
        actions.map((a) => (
          <Button key={a.action} variant={VARIANT[a.action]} disabled={run.isPending} onClick={() => start(a)}>
            {t(`action.${a.action}`)}
          </Button>
        ))
      )}
      {external ? (
        <a className="ui-btn" data-variant="secondary" href={regionalExportUrl(dataset.id)} download>
          {t("regional.export")}
        </a>
      ) : null}
      {regionalDecision ? (
        <Button
          variant="primary"
          disabled={decide.isPending}
          onClick={() => {
            setError(null);
            setRegional(true);
          }}
        >
          {t("regional.record")}
        </Button>
      ) : null}
      {!pending && !regional && error ? <FormError>{error}</FormError> : null}

      {regional ? (
        <RegionalDecisionDialog code={dataset.code} busy={decide.isPending} error={error} onCancel={() => setRegional(false)} onConfirm={(body) => decide.mutate(body)} />
      ) : null}

      {pending && reasonDialog ? (
        <ReasonDialog
          title={t(`dialog.${pending.action}.title`, { id: dataset.code })}
          confirmLabel={t(`action.${pending.action}`)}
          danger={pending.action === "reject"}
          busy={run.isPending}
          error={error}
          onCancel={() => setPending(null)}
          onConfirm={(reason) => run.mutate({ to: pending.to, reason })}
        />
      ) : null}

      {pending && !reasonDialog ? (
        <ConfirmDialog
          title={t(`dialog.${pending.action}.title`, { id: dataset.code })}
          confirmLabel={t(`action.${pending.action}`)}
          busy={run.isPending}
          error={error}
          onCancel={() => setPending(null)}
          onConfirm={() => run.mutate({ to: pending.to })}
        >
          <p>{t(`dialog.${pending.action}.body`)}</p>
          {pending.action === "publish" ? (
            <p className="small">
              {dataset.exportable ? t("dialog.publish.exportable") : t("dialog.publish.noExport")}
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
