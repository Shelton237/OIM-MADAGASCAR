"use client";

import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { loginInputSchema } from "@mdp/shared";
import { apiFetch, isApiError } from "../lib/api";
import { LOCALE_COOKIE, isLocale, safeNextPath, writePreference } from "../lib/preferences";
import { ArrowRightIcon, EyeIcon, EyeOffIcon, LockIcon, MailIcon, NetworkIcon, ShieldIcon } from "./LoginIcons";

interface LoginResponse {
  user: { locale: string };
  mustChangePassword: boolean;
  /** A second factor is enrolled: the session is pending until POST /auth/mfa/verify (page /login/mfa). */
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
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const emailId = useId();
  const passwordId = useId();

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
      if (isLocale(result.user.locale)) writePreference(LOCALE_COOKIE, result.user.locale);
      const suffix = next ? `?next=${encodeURIComponent(safeNextPath(next))}` : "";
      // Order of the steps: second factor, then password change (the challenge page forwards to it), then destination.
      const destination = result.mfaRequired ? `/login/mfa${suffix}` : result.mustChangePassword ? `/change-password${suffix}` : safeNextPath(next);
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
    <form className="lg-form" method="post" onSubmit={onSubmit} noValidate aria-labelledby="login-title">
      <h1 id="login-title" className="lg-title">
        {t("login.title")}
      </h1>
      <p className="lg-sub">{t("login.subtitle")}</p>
      {reason === "expired" ? (
        <p role="status" className="lg-notice lg-notice-warning">
          {t("login.reasons.expired")}
        </p>
      ) : null}
      {reason === "signed_out" ? (
        <p role="status" className="lg-notice">
          {t("login.reasons.signedOut")}
        </p>
      ) : null}
      {reason === "mfa" ? (
        <p role="status" className="lg-notice lg-notice-warning">
          {t("login.reasons.mfa")}
        </p>
      ) : null}
      {formError ? (
        <p role="alert" className="lg-alert">
          {formError}
        </p>
      ) : null}

      <div className="lg-field">
        <label className="lg-label" htmlFor={emailId}>
          {t("login.email")}
        </label>
        <div className="lg-input" data-invalid={fieldErrors.email ? "true" : undefined}>
          <MailIcon className="lg-input-icon" />
          <input
            id={emailId}
            type="email"
            name="email"
            autoComplete="username"
            placeholder={t("login.emailPlaceholder")}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={fieldErrors.email ? true : undefined}
            aria-describedby={fieldErrors.email ? `${emailId}-error` : undefined}
            required
          />
        </div>
        {fieldErrors.email ? (
          <p id={`${emailId}-error`} className="lg-error">
            {fieldErrors.email}
          </p>
        ) : null}
      </div>

      <div className="lg-field lg-field-password">
        <label className="lg-label" htmlFor={passwordId}>
          {t("login.password")}
        </label>
        <div className="lg-input" data-invalid={fieldErrors.password ? "true" : undefined}>
          <LockIcon className="lg-input-icon" />
          <input
            id={passwordId}
            type={showPassword ? "text" : "password"}
            name="password"
            autoComplete="current-password"
            placeholder={t("login.passwordPlaceholder")}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={fieldErrors.password ? true : undefined}
            aria-describedby={fieldErrors.password ? `${passwordId}-error` : undefined}
            required
          />
          <button
            type="button"
            className="lg-reveal"
            aria-pressed={showPassword}
            aria-label={showPassword ? t("login.hidePassword") : t("login.showPassword")}
            onClick={() => setShowPassword((v) => !v)}
          >
            {showPassword ? <EyeOffIcon /> : <EyeIcon />}
          </button>
        </div>
        {fieldErrors.password ? (
          <p id={`${passwordId}-error`} className="lg-error">
            {fieldErrors.password}
          </p>
        ) : null}
      </div>

      <div className="lg-forgot">
        <Link href="/login/info/forgot-password">{t("login.forgot")}</Link>
      </div>

      <button type="submit" className="lg-submit" disabled={busy} aria-busy={busy}>
        <span>{busy ? t("login.submitting") : t("login.submit")}</span>
        <ArrowRightIcon className="lg-submit-arrow" />
      </button>

      <div className="lg-notes">
        <div className="lg-note">
          <ShieldIcon className="lg-note-icon lg-note-shield" />
          <p>
            {t("login.privacyLine1")}
            <br />
            {t("login.privacyLine2")}
          </p>
        </div>
        <div className="lg-note lg-note-link">
          <NetworkIcon className="lg-note-icon lg-note-network" />
          <Link href="/login/info/request-access">{t("login.needAccess")}</Link>
        </div>
      </div>
    </form>
  );
}
