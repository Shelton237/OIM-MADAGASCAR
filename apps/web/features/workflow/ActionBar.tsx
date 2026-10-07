"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/features/shell/ui/Button";
import { ConfirmDialog } from "@/features/shell/ui/ConfirmDialog";
import { Dialog } from "@/features/shell/ui/Dialog";
import { FormError, SelectField } from "@/features/shell/ui/Fields";
import { useToast } from "@/features/shell/ui/Toast";
import type { DataState } from "@/features/shell/lib/states";
import { transitionDataset, type AllowedTransition, type DatasetDetail } from "./api";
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
  validate: "primary",
  reject: "danger",
  restore: "secondary",
  publish: "primary",
  reopen: "secondary",
};

const TOAST: Partial<Record<ActionName, string>> = {
  submit: "submitted",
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
  const reason = [choice ? tr(choice) : "", text.trim()].filter(Boolean).join(" — ");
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

/** Actions allowed by the server for this batch (R-VW-3, R-NF-11). Publishing never triggers an export (R-IO-3, R-IO-4). */
export function ActionBar({ dataset, onConflict }: { dataset: DatasetDetail; onConflict: () => void }) {
  const t = useTranslations("val");
  const te = useTranslations("val.errors");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [pending, setPending] = useState<Offered | null>(null);
  const [error, setError] = useState<string | null>(null);

  const actions = offered(dataset);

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

  function start(item: Offered) {
    setError(null);
    if (!needsConfirmation(item.action) && !item.requireReason) run.mutate({ to: item.to });
    else setPending(item);
  }

  const reasonDialog = pending && (pending.requireReason || pending.action === "reject" || pending.action === "reopen");

  return (
    <div className="val-actions" role="group" aria-label={t("actions.aria")}>
      {actions.length === 0 ? (
        <>
          <Button aria-disabled="true" aria-describedby={`why-${dataset.id}`} onClick={(e) => e.preventDefault()}>
            {t("action.none")}
          </Button>
          <span id={`why-${dataset.id}`} className="small">
            {t(`action.${waitReasonFor(dataset.state)}`)}
          </span>
        </>
      ) : (
        actions.map((a) => (
          <Button key={a.action} variant={VARIANT[a.action]} disabled={run.isPending} onClick={() => start(a)}>
            {t(`action.${a.action}`)}
          </Button>
        ))
      )}
      {!pending && error ? <FormError>{error}</FormError> : null}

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
