"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { loginInputSchema } from "@mdp/shared";
import { apiFetch, isApiError } from "../lib/api";
import { LOCALE_COOKIE, isLocale, safeNextPath, writePreference } from "../lib/preferences";
import { Button } from "../ui/Button";
import { FormError, TextField } from "../ui/Fields";
import { Banner } from "../ui/Tags";

interface LoginResponse {
  user: { locale: string };
  mustChangePassword: boolean;
  mfaRequired: boolean;
  expiresAt: string;
}

export interface LoginFormProps {
  /** Requested destination after sign-in (validated again here). */
  next?: string;
  /** Why the user landed here: "expired", "signed_out" or "mfa". */
  reason?: string;
}

export function LoginForm({ next, reason }: LoginFormProps) {
  const t = useTranslations("auth");
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const parsed = loginInputSchema.safeParse({ email, password });
    if (!parsed.success) {
      const errors: { email?: string; password?: string } = {};
      for (const issue of parsed.error.issues) {
        if (issue.path[0] === "email") errors.email = t("login.errors.emailInvalid");
        if (issue.path[0] === "password") errors.password = t("login.errors.passwordRequired");
      }
      setFieldErrors(errors);
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      const result = await apiFetch<LoginResponse>("/auth/login", { method: "POST", body: parsed.data });
      if (result.mfaRequired) {
        setFormError(t("login.errors.mfa"));
        setBusy(false);
        return;
      }
      if (isLocale(result.user.locale)) writePreference(LOCALE_COOKIE, result.user.locale);
      const destination = result.mustChangePassword
        ? `/change-password${next ? `?next=${encodeURIComponent(safeNextPath(next))}` : ""}`
        : safeNextPath(next);
      router.replace(destination);
      router.refresh();
    } catch (error) {
      setBusy(false);
      if (isApiError(error, "invalid_credentials")) {
        // One message for unknown account, wrong password, disabled and locked accounts: the API does not disclose which.
        setFormError(t("login.errors.invalid"));
      } else if (isApiError(error, "rate_limited")) {
        const minutes = error.retryAfter ? Math.max(1, Math.ceil(error.retryAfter / 60)) : null;
        setFormError(minutes ? t("login.errors.rateLimited", { minutes }) : t("login.errors.rateLimitedGeneric"));
      } else if (isApiError(error)) {
        setFormError(t("login.errors.generic"));
      } else {
        setFormError(t("login.errors.network"));
      }
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate aria-labelledby="login-title">
      <h1 id="login-title">{t("login.title")}</h1>
      {reason === "expired" ? <Banner tone="warning">{t("login.reasons.expired")}</Banner> : null}
      {reason === "signed_out" ? <Banner tone="info">{t("login.reasons.signedOut")}</Banner> : null}
      {reason === "mfa" ? <Banner tone="warning">{t("login.reasons.mfa")}</Banner> : null}
      {formError ? <FormError>{formError}</FormError> : null}
      <TextField
        label={t("login.email")}
        type="email"
        name="email"
        autoComplete="username"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={fieldErrors.email}
        required
      />
      <TextField
        label={t("login.password")}
        type="password"
        name="password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={fieldErrors.password}
        required
      />
      <Button type="submit" variant="primary" disabled={busy} aria-busy={busy}>
        {busy ? t("login.submitting") : t("login.submit")}
      </Button>
    </form>
  );
}
