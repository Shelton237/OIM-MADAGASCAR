"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "./Button";

export function LoadingState({ rows = 5 }: { rows?: number }) {
  const t = useTranslations("common");
  return (
    <div role="status" aria-live="polite" aria-busy="true" className="ui-card">
      <span className="sr-only">{t("loading")}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="ui-skeleton" style={{ margin: "14px 0", width: `${90 - ((i * 13) % 40)}%` }} />
      ))}
    </div>
  );
}

export function EmptyState({ children, action }: { children?: ReactNode; action?: ReactNode }) {
  const t = useTranslations("common");
  return (
    <div className="ui-state">
      <p>{children ?? t("empty")}</p>
      {action}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message?: string; onRetry?: () => void }) {
  const t = useTranslations("common");
  return (
    <div className="ui-state" role="alert">
      <p>{message ?? t("error")}</p>
      {onRetry ? <Button onClick={onRetry}>{t("retry")}</Button> : null}
    </div>
  );
}
