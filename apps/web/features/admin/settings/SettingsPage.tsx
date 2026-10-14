"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCan } from "@/features/shell/auth/SessionProvider";
import { apiFetch } from "@/features/shell/lib/api";
import { fetchDisclaimer, saveDisclaimer } from "@/features/shell/lib/context-api";
import { Button } from "@/features/shell/ui/Button";
import { CheckField, FormError, TextField } from "@/features/shell/ui/Fields";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import { adminErrorMessage } from "../errors";
import { RetentionSettings } from "../privacy/RetentionSettings";
import { AiSettings } from "./AiSettings";

/** Mirrors the authentication policy of docs/api/users.md (GET and PUT /settings/auth). */
export interface AuthPolicyForm {
  passwordMinLength: number;
  passwordRequireUpper: boolean;
  passwordRequireLower: boolean;
  passwordRequireDigit: boolean;
  passwordRequireSymbol: boolean;
  passwordMaxAgeDays: number;
  lockoutThreshold: number;
  lockoutMinutes: number;
  sessionIdleMinutes: number;
  sessionAbsoluteHours: number;
  mfaRequired: boolean;
}

const NUMBERS = [
  ["passwordMinLength", 8, 128],
  ["passwordMaxAgeDays", 0, 3650],
  ["lockoutThreshold", 1, 100],
  ["lockoutMinutes", 1, 1440],
  ["sessionIdleMinutes", 1, 1440],
  ["sessionAbsoluteHours", 1, 168],
] as const;
const BOOLS = ["passwordRequireUpper", "passwordRequireLower", "passwordRequireDigit", "passwordRequireSymbol"] as const;

function AuthPolicy() {
  const t = useTranslations("adm.settings");
  const te = useTranslations("adm.errors");
  const tc = useTranslations("common");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [form, setForm] = useState<Record<string, string | boolean> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const policy = useQuery({ queryKey: ["admin", "auth-policy"], queryFn: ({ signal }) => apiFetch<AuthPolicyForm>("/settings/auth", { signal }) });
  useEffect(() => {
    if (policy.data && form === null) setForm(Object.fromEntries(Object.entries(policy.data).map(([k, v]) => [k, typeof v === "boolean" ? v : String(v)])));
  }, [policy.data, form]);

  const save = useMutation({
    mutationFn: (body: Partial<AuthPolicyForm>) => apiFetch<AuthPolicyForm>("/settings/auth", { method: "PUT", body }),
    onSuccess: async () => {
      setError(null);
      notify(te("savedLogged"));
      setForm(null);
      await queryClient.invalidateQueries({ queryKey: ["admin", "auth-policy"] });
    },
    onError: (e) => setError(adminErrorMessage(te, e)),
  });

  if (policy.isPending || form === null) {
    return policy.isError ? <ErrorState message={adminErrorMessage(te, policy.error)} onRetry={() => policy.refetch()} /> : <LoadingState rows={4} />;
  }
  const invalid = (key: (typeof NUMBERS)[number]) => {
    const n = Number(form[key[0]]);
    return !Number.isInteger(n) || n < key[1] || n > key[2];
  };
  const hasInvalid = NUMBERS.some(invalid);
  const changed = Object.entries(form).some(([k, v]) => String(policy.data?.[k as keyof AuthPolicyForm]) !== String(v));

  function submit() {
    const body: Record<string, number | boolean> = {};
    for (const [k, v] of Object.entries(form as Record<string, string | boolean>)) {
      if (String(policy.data?.[k as keyof AuthPolicyForm]) === String(v)) continue;
      body[k] = typeof v === "boolean" ? v : Number(v);
    }
    save.mutate(body as Partial<AuthPolicyForm>);
  }

  return (
    <form
      className="ui-card"
      aria-labelledby="auth-policy-title"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h2 id="auth-policy-title">{t("authTitle")}</h2>
      {error ? <FormError>{error}</FormError> : null}
      {NUMBERS.map((n) => (
        <TextField
          key={n[0]}
          label={t(`auth.${n[0]}`)}
          type="number"
          min={n[1]}
          max={n[2]}
          value={String(form[n[0]])}
          error={invalid(n) ? t("range", { min: n[1], max: n[2] }) : null}
          onChange={(e) => setForm({ ...form, [n[0]]: e.target.value })}
        />
      ))}
      {BOOLS.map((b) => (
        <CheckField key={b} label={t(`auth.${b}`)} checked={Boolean(form[b])} onChange={(e) => setForm({ ...form, [b]: e.target.checked })} />
      ))}
      <CheckField label={t("auth.mfaRequired")} checked={Boolean(form.mfaRequired)} onChange={(e) => setForm({ ...form, mfaRequired: e.target.checked })} />
      <p className="tiny">{t("authNote")}</p>
      <Button type="submit" variant="primary" disabled={!changed || hasInvalid || save.isPending}>
        {tc("save")}
      </Button>
    </form>
  );
}

function Disclaimer() {
  const t = useTranslations("adm.settings");
  const te = useTranslations("adm.errors");
  const ts = useTranslations("state");
  const tc = useTranslations("common");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [fr, setFr] = useState<string | null>(null);
  const [en, setEn] = useState<string | null>(null);

  const current = useQuery({ queryKey: ["settings", "disclaimer"], queryFn: ({ signal }) => fetchDisclaimer(signal), retry: false });
  const save = useMutation({
    mutationFn: () => saveDisclaimer({ text: { fr: (fr ?? current.data?.text.fr ?? "").trim(), en: (en ?? current.data?.text.en ?? "").trim() } }),
    onSuccess: async () => {
      notify(te("savedLogged"));
      setFr(null);
      setEn(null);
      await queryClient.invalidateQueries({ queryKey: ["settings", "disclaimer"] });
    },
    onError: (e) => notify(adminErrorMessage(te, e), "error"),
  });

  if (current.isPending) return <LoadingState rows={3} />;
  const valueFr = fr ?? current.data?.text.fr ?? "";
  const valueEn = en ?? current.data?.text.en ?? "";
  const dirty = fr !== null || en !== null;

  return (
    <form
      className="ui-card"
      aria-labelledby="disclaimer-title"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h2 id="disclaimer-title">{t("disclaimerTitle")}</h2>
      <p className="small">{t("disclaimerHelp")}</p>
      <div className="ui-field">
        <label className="ui-label" htmlFor="disc-fr">
          {t("disclaimerFr")}
        </label>
        <textarea id="disc-fr" className="ui-input val-textarea" rows={3} value={valueFr} onChange={(e) => setFr(e.target.value)} />
      </div>
      <div className="ui-field">
        <label className="ui-label" htmlFor="disc-en">
          {t("disclaimerEn")}
        </label>
        <textarea id="disc-en" className="ui-input val-textarea" rows={3} value={valueEn} onChange={(e) => setEn(e.target.value)} />
      </div>
      <p className="small">{t("preview")}</p>
      <Banner tone="warning">
        <strong>{ts("provisional")}.</strong> {valueFr.trim() || ts("banner.defaultText")}
      </Banner>
      <Button type="submit" variant="primary" disabled={!dirty || save.isPending}>
        {tc("save")}
      </Button>
    </form>
  );
}

/** Authentication policy (R-AC-4, R-AC-5), provisional-data disclaimer text (R-VW-1) and AI drafting (R-RP-5, R-RP-6). */
export function SettingsPage() {
  const t = useTranslations("adm.settings");
  const te = useTranslations("adm.errors");
  const allowed = useCan("settings:manage");
  if (!allowed) return <ErrorState message={te("forbidden")} />;
  return (
    <section aria-labelledby="settings-title" className="adm-grid">
      <h1 id="settings-title">{t("title")}</h1>
      <Disclaimer />
      <AuthPolicy />
      <AiSettings />
      <RetentionSettings />
    </section>
  );
}
