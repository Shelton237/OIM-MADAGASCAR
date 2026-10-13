"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { apiFetch, isApiError } from "../lib/api";
import { safeNextPath } from "../lib/preferences";
import { Button } from "../ui/Button";
import { FormError, TextField } from "../ui/Fields";
import { Banner } from "../ui/Tags";

const KNOWN_ISSUES = ["too_short", "too_long", "no_upper", "no_lower", "no_digit", "no_symbol", "contains_identity"] as const;

export function ChangePasswordForm({ forced, next }: { forced: boolean; next?: string }) {
  const t = useTranslations("auth.changePassword");
  const router = useRouter();
  const [current, setCurrent] = useState("");
  const [fresh, setFresh] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<{ current?: string; fresh?: string; confirm?: string }>({});
  const [issues, setIssues] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setIssues([]);
    const nextErrors: typeof errors = {};
    if (!current) nextErrors.current = t("errors.currentRequired");
    if (!fresh) nextErrors.fresh = t("errors.newRequired");
    if (fresh && confirm !== fresh) nextErrors.confirm = t("errors.mismatch");
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setBusy(true);
    try {
      await apiFetch("/auth/change-password", { method: "POST", body: { currentPassword: current, newPassword: fresh } });
      router.replace(safeNextPath(next));
      router.refresh();
    } catch (error) {
      setBusy(false);
      if (isApiError(error, "weak_password")) {
        const list = (error.details as { issues?: string[] } | undefined)?.issues ?? [];
        setIssues(list.filter((i): i is (typeof KNOWN_ISSUES)[number] => (KNOWN_ISSUES as readonly string[]).includes(i)));
        setFormError(t("errors.weak"));
      } else if (isApiError(error, "invalid_credentials")) {
        setErrors({ current: t("errors.currentWrong") });
      } else {
        setFormError(t("errors.generic"));
      }
    }
  }

  return (
    <form method="post" onSubmit={onSubmit} noValidate aria-labelledby="cp-title">
      <h1 id="cp-title">{t("title")}</h1>
      {forced ? <Banner tone="warning">{t("forced")}</Banner> : null}
      {formError ? <FormError>{formError}</FormError> : null}
      {issues.length > 0 ? (
        <ul aria-label={t("rules")}>
          {issues.map((issue) => (
            <li key={issue}>{t(`issues.${issue}`)}</li>
          ))}
        </ul>
      ) : null}
      <TextField
        label={t("current")}
        type="password"
        autoComplete="current-password"
        value={current}
        onChange={(e) => setCurrent(e.target.value)}
        error={errors.current}
      />
      <TextField
        label={t("new")}
        type="password"
        autoComplete="new-password"
        value={fresh}
        onChange={(e) => setFresh(e.target.value)}
        error={errors.fresh}
        help={t("help")}
      />
      <TextField
        label={t("confirm")}
        type="password"
        autoComplete="new-password"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        error={errors.confirm}
      />
      <Button type="submit" variant="primary" disabled={busy} aria-busy={busy}>
        {t("submit")}
      </Button>
    </form>
  );
}
