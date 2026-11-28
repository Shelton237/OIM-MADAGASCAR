"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "@/features/shell/lib/api";
import type { RoundSummary } from "@/features/shell/lib/context-api";
import { Button } from "@/features/shell/ui/Button";
import { Dialog } from "@/features/shell/ui/Dialog";
import { FormError, SelectField, TextField } from "@/features/shell/ui/Fields";
import { useToast } from "@/features/shell/ui/Toast";
import { ROUND_STATUSES, saveProjectRound, type RoundStatus } from "./api";

/** Creates a round or edits one. The identifier is never asked: the application assigns it. */
export function RoundDialog({ projectId, round, onClose }: { projectId: string; round?: RoundSummary; onClose: () => void }) {
  const t = useTranslations("proj.round");
  const tc = useTranslations("common");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [label, setLabel] = useState(round?.label ?? "");
  const [from, setFrom] = useState(round?.from ?? "");
  const [to, setTo] = useState(round?.to ?? "");
  const [status, setStatus] = useState<RoundStatus>((round?.status as RoundStatus | undefined) ?? "planned");
  const [errors, setErrors] = useState<{ label?: string; from?: string; to?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => saveProjectRound(projectId, { ...(round ? { id: round.id } : {}), label: label.trim(), from, to, status }),
    onSuccess: async (saved) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["projects", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["context", "rounds"] }),
      ]);
      notify(t(round ? "updated" : "created", { label: saved.label }));
      onClose();
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === "conflict") setErrors({ label: t("labelTaken") });
      else if (error instanceof ApiError && error.code === "forbidden") setFormError(t("forbidden"));
      else setFormError(t("failed"));
    },
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    const next: typeof errors = {};
    if (!label.trim()) next.label = t("labelRequired");
    if (!from) next.from = t("dateRequired");
    if (!to) next.to = t("dateRequired");
    else if (from && from > to) next.to = t("endBeforeStart");
    setErrors(next);
    if (Object.keys(next).length === 0) save.mutate();
  }

  return (
    <Dialog title={round ? t("editTitle") : t("createTitle")} onClose={onClose} hideClose>
      <form onSubmit={onSubmit} noValidate>
        {formError ? <FormError>{formError}</FormError> : null}
        <TextField label={t("label")} help={t("labelHelp")} value={label} onChange={(e) => setLabel(e.target.value)} error={errors.label} maxLength={200} autoComplete="off" data-autofocus required />
        <div className="ui-form-grid">
          <TextField label={t("from")} type="date" value={from} onChange={(e) => setFrom(e.target.value)} error={errors.from} required />
          <TextField label={t("to")} type="date" value={to} onChange={(e) => setTo(e.target.value)} error={errors.to} required />
        </div>
        <SelectField label={t("status")} help={t("statusHelp")} value={status} onChange={(e) => setStatus(e.target.value as RoundStatus)}>
          {ROUND_STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`statuses.${s}`)}
            </option>
          ))}
        </SelectField>
        <div className="ui-dialog-actions">
          <Button onClick={onClose} disabled={save.isPending}>
            {tc("cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={save.isPending} aria-busy={save.isPending}>
            {round ? t("save") : t("create")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
