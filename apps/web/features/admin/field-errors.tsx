"use client";

import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { adminFieldErrors, issueFor, unclaimedIssues } from "./errors";

export interface FieldErrors {
  /** Issues of the last refused save, keyed by dotted path. */
  issues: Record<string, string>;
  /** Reads the field issues of a failed save (empty for other errors) and returns them. */
  capture: (error: unknown) => Record<string, string>;
  clear: () => void;
  /** Translated message for the first issue under one of `keys`, or null: pass it to the field's `error` prop. */
  fieldError: (...keys: string[]) => string | null;
  /** True when the last refusal carried field issues. */
  hasIssues: boolean;
}

/**
 * Field-level validation errors returned by the server (422 `validation_failed`), shown next to the matching
 * control (WCAG 3.3.1): `<TextField error={local ?? fieldError("name")} />`. Local checks stay first; the server
 * still decides.
 */
export function useFieldErrors(prefix?: string): FieldErrors {
  const t = useTranslations("adm.fieldErrors");
  const [issues, setIssues] = useState<Record<string, string>>({});
  const capture = useCallback(
    (error: unknown) => {
      const found = adminFieldErrors(error, prefix);
      setIssues(found);
      return found;
    },
    [prefix],
  );
  const clear = useCallback(() => setIssues({}), []);
  const fieldError = useCallback(
    (...keys: string[]) => {
      const hit = issueFor(issues, keys);
      return hit ? t("invalid", { detail: hit.message }) : null;
    },
    [issues, t],
  );
  return useMemo(() => ({ issues, capture, clear, fieldError, hasIssues: Object.keys(issues).length > 0 }), [issues, capture, clear, fieldError]);
}

/** Server issues that no control of the form claims, listed with their path so that nothing is lost. */
export function UnclaimedIssues({ issues, claimed }: { issues: Record<string, string>; claimed: readonly string[] }) {
  const t = useTranslations("adm.fieldErrors");
  const rest = unclaimedIssues(issues, claimed);
  if (rest.length === 0) return null;
  return (
    <ul className="small" aria-label={t("otherLabel")}>
      {rest.map(([path, message]) => (
        <li key={path}>
          <code>{path || "-"}</code> {message}
        </li>
      ))}
    </ul>
  );
}
