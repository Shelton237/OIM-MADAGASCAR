"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { FormError } from "./Fields";

export interface ConfirmDialogProps {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
  error?: string | null;
  danger?: boolean;
}

/** Confirmation required before any destructive action (06-administration.md 5.9). The dialog stays open on error. */
export function ConfirmDialog({ title, children, confirmLabel, onConfirm, onCancel, busy, error, danger }: ConfirmDialogProps) {
  const t = useTranslations("common");
  return (
    <Dialog title={title} onClose={onCancel} hideClose>
      {error ? <FormError>{error}</FormError> : null}
      <div>{children}</div>
      <div className="ui-dialog-actions">
        <Button data-autofocus onClick={onCancel} disabled={busy}>
          {t("cancel")}
        </Button>
        <Button variant={danger ? "danger" : "primary"} onClick={onConfirm} disabled={busy} aria-busy={busy}>
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
