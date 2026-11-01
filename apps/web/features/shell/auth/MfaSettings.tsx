"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isApiError } from "../lib/api";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { FormError, TextField } from "../ui/Fields";
import { ErrorState, LoadingState } from "../ui/States";
import { Banner, StatusTag } from "../ui/Tags";
import { useToast } from "../ui/Toast";
import {
  MFA_STATUS_KEY,
  confirmEnrolment,
  disableMfa,
  fetchMfaStatus,
  regenerateRecoveryCodes,
  revokeAllDevices,
  revokeDevice,
  startEnrolment,
  type EnrolmentStartRecord,
  type MfaStatusRecord,
} from "./mfa-api";
import { QrCode } from "./QrCode";
import "./mfa.css";

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** `te` translates the `auth.security.errors` namespace. */
function errorText(te: Translate, error: unknown): string {
  if (isApiError(error, "invalid_mfa_code")) return te("invalidCode");
  if (isApiError(error, "invalid_credentials")) return te("badPassword");
  if (isApiError(error, "rate_limited")) return te("rateLimited");
  if (isApiError(error, "conflict")) return te("conflict");
  if (isApiError(error)) return te("generic");
  return te("network");
}

const CODE_RE = /^\d{6}$/;

function CodeField({ value, onChange, error, label, help }: { value: string; onChange: (v: string) => void; error?: string | null; label: string; help?: string }) {
  return (
    <TextField
      label={label}
      help={help}
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="\d{6}"
      maxLength={6}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, ""))}
      error={error}
      data-autofocus
    />
  );
}

/** Recovery codes, shown once; the parent forgets them as soon as the dialog closes. */
function RecoveryCodesDialog({ codes, onClose }: { codes: string[]; onClose: () => void }) {
  const t = useTranslations("auth.security.recovery");
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <Dialog title={t("title")} onClose={onClose} hideClose persistent>
      <Banner tone="warning">{t("warning")}</Banner>
      <ol className="mfa-codes" aria-label={t("listLabel")} data-testid="recovery-codes">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ol>
      <p className="small" role="status">
        {copied ? t("copied") : t("hint")}
      </p>
      <div className="ui-dialog-actions">
        <Button onClick={copy}>{t("copy")}</Button>
        <Button variant="primary" data-autofocus onClick={onClose}>
          {t("done")}
        </Button>
      </div>
    </Dialog>
  );
}

function EnrolmentCard({ start, onDone, onCancel }: { start: EnrolmentStartRecord; onDone: (codes: string[]) => void; onCancel: () => void }) {
  const t = useTranslations("auth.security.enrol");
  const te = useTranslations("auth.security.errors");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const confirm = useMutation({
    mutationFn: () => confirmEnrolment(code),
    onSuccess: (r) => onDone(r.recoveryCodes),
    onError: (e) => {
      setCode("");
      setError(errorText(te, e));
    },
  });
  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!CODE_RE.test(code)) {
      setError(te("codeFormat"));
      return;
    }
    setError(null);
    confirm.mutate();
  }
  return (
    <section className="ui-card" aria-labelledby="enrol-title">
      <h2 id="enrol-title">{t("title")}</h2>
      <ol className="mfa-steps">
        <li>{t("step1")}</li>
        <li>{t("step2")}</li>
        <li>{t("step3")}</li>
      </ol>
      <div className="mfa-enrol">
        <div className="mfa-qr-frame">
          <QrCode value={start.otpauthUrl} label={t("qrLabel", { issuer: start.issuer, account: start.account })} />
        </div>
        <div>
          <p className="small">{t("manual")}</p>
          <code className="ui-secret" data-testid="mfa-secret">
            {start.secret.replace(/(.{4})/g, "$1 ").trim()}
          </code>
          <p className="small">{t("manualParams")}</p>
          <form onSubmit={onSubmit} noValidate>
            {error ? <FormError>{error}</FormError> : null}
            <CodeField label={t("codeLabel")} help={t("codeHelp")} value={code} onChange={setCode} />
            <div className="mfa-actions">
              <Button type="submit" variant="primary" disabled={confirm.isPending} aria-busy={confirm.isPending}>
                {t("confirm")}
              </Button>
              <Button onClick={onCancel} disabled={confirm.isPending}>
                {t("cancel")}
              </Button>
            </div>
          </form>
        </div>
      </div>
    </section>
  );
}

function DisableDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const t = useTranslations("auth.security.disable");
  const te = useTranslations("auth.security.errors");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({ mutationFn: () => disableMfa(password, code), onSuccess: onDone, onError: (e) => setError(errorText(te, e)) });
  return (
    <Dialog title={t("title")} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!password || !CODE_RE.test(code)) {
            setError(te("fields"));
            return;
          }
          setError(null);
          m.mutate();
        }}
        noValidate
      >
        <p>{t("body")}</p>
        {error ? <FormError>{error}</FormError> : null}
        <TextField label={t("password")} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} data-autofocus />
        <TextField label={t("code")} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
        <div className="ui-dialog-actions">
          <Button onClick={onClose} disabled={m.isPending}>
            {t("cancel")}
          </Button>
          <Button type="submit" variant="danger" disabled={m.isPending} aria-busy={m.isPending}>
            {t("confirm")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RegenerateDialog({ onClose, onDone }: { onClose: () => void; onDone: (codes: string[]) => void }) {
  const t = useTranslations("auth.security.regenerate");
  const te = useTranslations("auth.security.errors");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const m = useMutation({ mutationFn: () => regenerateRecoveryCodes(code), onSuccess: (r) => onDone(r.recoveryCodes), onError: (e) => setError(errorText(te, e)) });
  return (
    <Dialog title={t("title")} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!CODE_RE.test(code)) {
            setError(te("codeFormat"));
            return;
          }
          setError(null);
          m.mutate();
        }}
        noValidate
      >
        <p>{t("body")}</p>
        {error ? <FormError>{error}</FormError> : null}
        <CodeField label={t("code")} value={code} onChange={setCode} />
        <div className="ui-dialog-actions">
          <Button onClick={onClose} disabled={m.isPending}>
            {t("cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={m.isPending} aria-busy={m.isPending}>
            {t("confirm")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ObligationBanner({ status, required }: { status: MfaStatusRecord; required: boolean }) {
  const t = useTranslations("auth.security.obligation");
  const format = useFormatter();
  if (status.enabled || status.obligation.status === "none") return required ? <Banner tone="info">{t("info")}</Banner> : null;
  const until = format.dateTime(new Date(status.obligation.graceEndsAt), { dateStyle: "long" });
  if (status.obligation.status === "blocked") return <Banner tone="danger">{t("blocked")}</Banner>;
  return <Banner tone="warning">{t("grace", { date: until })}</Banner>;
}

export function MfaSettings({ required = false }: { required?: boolean }) {
  const t = useTranslations("auth.security");
  const te = useTranslations("auth.security.errors");
  const format = useFormatter();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const status = useQuery({ queryKey: MFA_STATUS_KEY, queryFn: ({ signal }) => fetchMfaStatus(signal) });
  const [enrolment, setEnrolment] = useState<EnrolmentStartRecord | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [dialog, setDialog] = useState<"disable" | "regenerate" | null>(null);
  const [startError, setStartError] = useState<string | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: MFA_STATUS_KEY });
  const begin = useMutation({
    mutationFn: startEnrolment,
    onSuccess: (r) => {
      setStartError(null);
      setEnrolment(r);
    },
    onError: (e) => setStartError(errorText(te, e)),
  });
  const revokeOne = useMutation({ mutationFn: revokeDevice, onSuccess: () => void refresh().then(() => notify(t("devices.revoked"))), onError: (e) => notify(errorText(te, e), "error") });
  const revokeAll = useMutation({ mutationFn: revokeAllDevices, onSuccess: () => void refresh().then(() => notify(t("devices.revokedAll"))), onError: (e) => notify(errorText(te, e), "error") });

  if (status.isPending) return <LoadingState />;
  if (status.isError) return <ErrorState message={errorText(te, status.error)} error={status.error} onRetry={() => status.refetch()} />;
  const s = status.data;

  return (
    <div className="mfa-stack">
      <ObligationBanner status={s} required={required || s.required} />

      {enrolment ? (
        <EnrolmentCard
          start={enrolment}
          onCancel={() => setEnrolment(null)}
          onDone={(recoveryCodes) => {
            setEnrolment(null);
            setCodes(recoveryCodes);
            void refresh();
            // Server layouts read the obligation from the session: refresh them so banners and redirects follow.
            router.refresh();
          }}
        />
      ) : (
        <section className="ui-card" aria-labelledby="mfa-status-title">
          <h2 id="mfa-status-title">
            {t("factor.title")}{" "}
            {s.enabled ? <StatusTag tone="success">{t("factor.on")}</StatusTag> : <StatusTag tone="warning">{t("factor.off")}</StatusTag>}
          </h2>
          {s.enabled ? (
            <>
              <p>{t("factor.enabledSince", { date: s.confirmedAt ? format.dateTime(new Date(s.confirmedAt), { dateStyle: "long" }) : "" })}</p>
              <p className="small">{t("factor.recoveryLeft", { count: s.recoveryCodesRemaining })}</p>
              <div className="mfa-actions">
                <Button onClick={() => setDialog("regenerate")}>{t("factor.regenerate")}</Button>
                <Button variant="danger" onClick={() => setDialog("disable")} disabled={s.required} aria-describedby={s.required ? "mfa-required-note" : undefined}>
                  {t("factor.disable")}
                </Button>
              </div>
              {s.required ? (
                <p id="mfa-required-note" className="small">
                  {t("factor.requiredNote")}
                </p>
              ) : null}
            </>
          ) : (
            <>
              <p>{t("factor.intro")}</p>
              {startError ? <FormError>{startError}</FormError> : null}
              <Button variant="primary" onClick={() => begin.mutate()} disabled={begin.isPending} aria-busy={begin.isPending}>
                {s.pendingEnrolment ? t("factor.resume") : t("factor.enable")}
              </Button>
            </>
          )}
        </section>
      )}

      {s.enabled ? (
        <section className="ui-card" aria-labelledby="mfa-devices-title">
          <h2 id="mfa-devices-title">{t("devices.title")}</h2>
          <p className="small">{t("devices.intro")}</p>
          {s.trustedDevices.length === 0 ? (
            <p>{t("devices.none")}</p>
          ) : (
            <>
              <ul className="mfa-devices">
                {s.trustedDevices.map((d) => (
                  <li key={d.id}>
                    <span>
                      <strong>{d.current ? t("devices.current") : t("devices.other")}</strong>
                      <br />
                      <span className="small">
                        {t("devices.line", {
                          since: format.dateTime(new Date(d.createdAt), { dateStyle: "medium" }),
                          until: format.dateTime(new Date(d.expiresAt), { dateStyle: "medium" }),
                        })}
                        {d.userAgent ? ` · ${d.userAgent.slice(0, 60)}` : ""}
                      </span>
                    </span>
                    <Button size="sm" onClick={() => revokeOne.mutate(d.id)} disabled={revokeOne.isPending} aria-label={t("devices.revokeLabel", { since: format.dateTime(new Date(d.createdAt), { dateStyle: "medium" }) })}>
                      {t("devices.revoke")}
                    </Button>
                  </li>
                ))}
              </ul>
              <div className="mfa-actions">
                <Button onClick={() => revokeAll.mutate()} disabled={revokeAll.isPending}>
                  {t("devices.revokeAll")}
                </Button>
              </div>
            </>
          )}
        </section>
      ) : null}

      {codes ? <RecoveryCodesDialog codes={codes} onClose={() => setCodes(null)} /> : null}
      {dialog === "disable" ? (
        <DisableDialog
          onClose={() => setDialog(null)}
          onDone={() => {
            setDialog(null);
            notify(t("disable.done"));
            void refresh();
            router.refresh();
          }}
        />
      ) : null}
      {dialog === "regenerate" ? (
        <RegenerateDialog
          onClose={() => setDialog(null)}
          onDone={(recoveryCodes) => {
            setDialog(null);
            setCodes(recoveryCodes);
            void refresh();
          }}
        />
      ) : null}
    </div>
  );
}
