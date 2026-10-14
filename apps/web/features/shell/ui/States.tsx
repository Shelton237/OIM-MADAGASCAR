"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { connectionErrorKey } from "../lib/api";
import { useElapsed } from "../lib/network";
import { Button } from "./Button";

/** Skeletons appear only after this delay, so that fast answers do not flicker. */
export const SKELETON_DELAY_MS = 200;
/** After this delay a loading state says that it is still working (slow connections). */
export const SLOW_HINT_MS = 8000;

export interface LoadingStateProps {
  rows?: number;
  /** Delay before the skeleton is drawn (the status stays announced to assistive technologies from the start). */
  delayMs?: number;
  /** Delay before the "still loading" hint; 0 disables it. */
  slowAfterMs?: number;
}

export function LoadingState({ rows = 5, delayMs = SKELETON_DELAY_MS, slowAfterMs = SLOW_HINT_MS }: LoadingStateProps) {
  const t = useTranslations("common");
  const tn = useTranslations("shell.net");
  const visible = useElapsed(delayMs);
  const slow = useElapsed(slowAfterMs, slowAfterMs > 0);
  return (
    <div role="status" aria-live="polite" aria-busy="true" className={visible ? "ui-card" : undefined} data-skeleton={visible ? "shown" : "pending"}>
      <span className="sr-only">{t("loading")}</span>
      {visible
        ? Array.from({ length: rows }, (_, i) => <div key={i} className="ui-skeleton" style={{ margin: "14px 0", width: `${90 - ((i * 13) % 40)}%` }} />)
        : null}
      {slow ? <p className="small">{tn("slow")}</p> : null}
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

export interface ErrorStateProps {
  message?: string;
  /** Draws "Réessayer"; pass the query's refetch. Omit only when retrying cannot help (missing rights). */
  onRetry?: () => void;
  /** The failure itself: a time limit or a lost connection adds an explanation under the message. */
  error?: unknown;
}

export function ErrorState({ message, onRetry, error }: ErrorStateProps) {
  const t = useTranslations("common");
  const tn = useTranslations("shell.net");
  const reason = connectionErrorKey(error);
  return (
    <div className="ui-state" role="alert">
      <p>{message ?? t("error")}</p>
      {reason ? <p className="small">{tn(reason)}</p> : null}
      {onRetry ? <Button onClick={onRetry}>{t("retry")}</Button> : null}
    </div>
  );
}
