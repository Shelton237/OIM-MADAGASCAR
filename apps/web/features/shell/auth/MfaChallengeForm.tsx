"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { apiFetch, isApiError } from "../lib/api";
import { safeNextPath } from "../lib/preferences";
import { ArrowRightIcon, LockIcon } from "./LoginIcons";

interface VerifyResponse {
  ok: boolean;
  expiresAt: string;
  usedRecoveryCode: boolean;
  recoveryCodesRemaining: number | null;
  mustChangePassword: boolean;
}

export interface MfaChallengeFormProps {
  next?: string;
}

/**
 * Second step of the sign-in (ADR-0028): six-digit code from the authenticator application, or a recovery code.
 * The pending session lasts five minutes; after that the API answers 401 and the user starts again.
 */
export function MfaChallengeForm({ next }: MfaChallengeFormProps) {
  const t = useTranslations("auth.mfa");
  const router = useRouter();
  const [mode, setMode] = useState<"code" | "recovery">("code");
  const [value, setValue] = useState("");
  const [remember, setRemember] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputId = useId();
  const rememberId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, [mode]);

  async function signOut() {
    try {
      await apiFetch("/auth/logout", { method: "POST" });
    } catch {
      // Already gone: the login page is the destination either way.
    }
    window.location.assign("/login");
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const trimmed = value.trim();
    if (mode === "code" && !/^\d{6}$/.test(trimmed.replace(/\s+/g, ""))) {
      setError(t("errors.codeFormat"));
      return;
    }
    if (mode === "recovery" && trimmed.replace(/[^A-Za-z2-7]/g, "").length !== 10) {
      setError(t("errors.recoveryFormat"));
      return;
    }
    setBusy(true);
    try {
      const body = mode === "code" ? { code: trimmed, rememberDevice: remember } : { recoveryCode: trimmed, rememberDevice: remember };
      const result = await apiFetch<VerifyResponse>("/auth/mfa/verify", { method: "POST", body });
      if (result.usedRecoveryCode && result.recoveryCodesRemaining !== null) {
        setNotice(t("recoveryUsed", { remaining: result.recoveryCodesRemaining }));
      }
      const destination = result.mustChangePassword
        ? `/change-password${next ? `?next=${encodeURIComponent(safeNextPath(next))}` : ""}`
        : safeNextPath(next);
      router.replace(destination);
      router.refresh();
    } catch (err) {
      setBusy(false);
      setValue("");
      inputRef.current?.focus();
      if (isApiError(err, "invalid_mfa_code")) setError(mode === "code" ? t("errors.invalidCode") : t("errors.invalidRecovery"));
      else if (isApiError(err, "rate_limited")) {
        const minutes = err.retryAfter ? Math.max(1, Math.ceil(err.retryAfter / 60)) : null;
        setError(minutes ? t("errors.rateLimited", { minutes }) : t("errors.rateLimitedGeneric"));
      } else if (isApiError(err, "unauthenticated")) {
        window.location.assign("/login?reason=expired");
      } else if (isApiError(err)) setError(t("errors.generic"));
      else setError(t("errors.network"));
    }
  }

  return (
    <form className="lg-form" method="post" onSubmit={onSubmit} noValidate aria-labelledby="mfa-title">
      <h1 id="mfa-title" className="lg-title">
        {t("title")}
      </h1>
      <p className="lg-sub">{mode === "code" ? t("subtitle") : t("subtitleRecovery")}</p>
      {notice ? (
        <p role="status" className="lg-notice lg-notice-warning">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="lg-alert">
          {error}
        </p>
      ) : null}

      <div className="lg-field">
        <label className="lg-label" htmlFor={inputId}>
          {mode === "code" ? t("codeLabel") : t("recoveryLabel")}
        </label>
        <div className="lg-input" data-invalid={error ? "true" : undefined}>
          <LockIcon className="lg-input-icon" />
          <input
            ref={inputRef}
            id={inputId}
            name={mode === "code" ? "code" : "recoveryCode"}
            type="text"
            inputMode={mode === "code" ? "numeric" : "text"}
            autoComplete="one-time-code"
            autoCapitalize={mode === "code" ? "off" : "characters"}
            spellCheck={false}
            maxLength={mode === "code" ? 7 : 12}
            placeholder={mode === "code" ? t("codePlaceholder") : t("recoveryPlaceholder")}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${inputId}-help`}
            required
          />
        </div>
        <p id={`${inputId}-help`} className="lg-notice">
          {mode === "code" ? t("codeHelp") : t("recoveryHelp")}
        </p>
      </div>

      <div className="lg-field mfa-remember">
        <input id={rememberId} type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        <label htmlFor={rememberId}>{t("remember")}</label>
      </div>

      <button type="submit" className="lg-submit" disabled={busy} aria-busy={busy}>
        <span>{busy ? t("submitting") : t("submit")}</span>
        <ArrowRightIcon className="lg-submit-arrow" />
      </button>

      <div className="lg-forgot mfa-links">
        <button
          type="button"
          className="mfa-linkbtn"
          onClick={() => {
            setMode(mode === "code" ? "recovery" : "code");
            setValue("");
            setError(null);
          }}
        >
          {mode === "code" ? t("useRecovery") : t("useCode")}
        </button>
        <button type="button" className="mfa-linkbtn" onClick={signOut}>
          {t("cancel")}
        </button>
      </div>
      <p className="lg-notice">{t("lostHelp")}</p>
    </form>
  );
}
