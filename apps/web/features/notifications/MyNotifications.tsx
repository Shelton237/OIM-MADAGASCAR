"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CONTACT_CHANNELS, DIGEST_MODES, PREFERENCE_EVENTS, USER_CHANNELS, type ContactChannel, type ContactView, type DigestMode, type GatewayPreferenceView, type PreferenceEvent, type UserChannel } from "@mdp/shared";
import { ApiError } from "@/features/shell/lib/api";
import { Button } from "@/features/shell/ui/Button";
import { CheckField, FormError, TextField } from "@/features/shell/ui/Fields";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { StatusTag } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import "./notifications.css";
import { addContact, deleteContact, fetchContacts, fetchPreferences, resendCode, revokeContact, savePreferences, verifyContact } from "./api";

/**
 * "My notifications" (user menu): phone numbers for SMS and WhatsApp (consent, one-time code, revocation, deletion) and
 * the channel matrix per event with the digest choice (ADR-0021). The server decides; this screen only explains.
 */

function errorText(t: (k: string, v?: Record<string, string | number>) => string, e: unknown): string {
  if (e instanceof ApiError) {
    const reason = e.message;
    if (["invalid_phone", "invalid_code", "code_expired", "too_many_attempts", "code_required", "already_verified"].includes(reason)) {
      const remaining = (e.details as { remaining?: number } | undefined)?.remaining;
      return reason === "invalid_code" && typeof remaining === "number" ? t("errors.invalidCodeRemaining", { remaining }) : t(`errors.${reason}`);
    }
    if (e.code === "rate_limited") return t("errors.rateLimited");
  }
  return t("errors.generic");
}

function ContactCard({ contact }: { contact: ContactView }) {
  const t = useTranslations("shell.notif");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [phone, setPhone] = useState("");
  const [consent, setConsent] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const channel = contact.channel;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["me", "contacts"] });
  const onError = (e: unknown) => setError(errorText(t, e));

  const done = (message: string, reset?: () => void) => () => {
    setError(null);
    reset?.();
    notify(message);
    void refresh();
  };
  const add = useMutation({
    mutationFn: () => addContact(channel, phone),
    onSuccess: done(t("codeSent"), () => {
      setPhone("");
      setConsent(false);
    }),
    onError,
  });
  const verify = useMutation({ mutationFn: () => verifyContact(channel, code), onSuccess: done(t("verifiedToast"), () => setCode("")), onError });
  const resend = useMutation({ mutationFn: () => resendCode(channel), onSuccess: done(t("codeSent")), onError });
  const revoke = useMutation({ mutationFn: () => revokeContact(channel), onSuccess: done(t("revokedToast")), onError });
  const remove = useMutation({ mutationFn: () => deleteContact(channel), onSuccess: done(t("deletedToast")), onError });

  const hasNumber = Boolean(contact.hint);
  const status = contact.verified ? (
    <StatusTag tone="success">{t("status.verified")}</StatusTag>
  ) : hasNumber ? (
    <StatusTag tone="warning">{t("status.unverified")}</StatusTag>
  ) : contact.revokedAt ? (
    <StatusTag tone="neutral">{t("status.revoked")}</StatusTag>
  ) : (
    <StatusTag tone="neutral">{t("status.none")}</StatusTag>
  );

  return (
    <section className="ui-card" aria-labelledby={`contact-${channel}`}>
      <h3 id={`contact-${channel}`}>
        {t(`channels.${channel}`)} {status}
      </h3>
      {error ? <FormError>{error}</FormError> : null}
      {hasNumber ? <p>{t("numberHint", { hint: contact.hint ?? "" })}</p> : null}
      {contact.consentAt ? <p className="small">{t("consentLine", { date: new Date(contact.consentAt).toLocaleString() })}</p> : null}

      {hasNumber && !contact.verified ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (/^\d{6}$/.test(code)) verify.mutate();
          }}
        >
          <TextField label={t("codeLabel")} help={t("codeHelp")} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
          <div className="notif-actions">
            <Button type="submit" variant="primary" disabled={!/^\d{6}$/.test(code) || verify.isPending}>
              {t("verify")}
            </Button>
            <Button onClick={() => resend.mutate()} disabled={resend.isPending}>
              {t("resend")}
            </Button>
          </div>
        </form>
      ) : null}

      {!hasNumber ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (consent && phone.trim()) add.mutate();
          }}
        >
          <TextField label={t("phoneLabel")} help={t("phoneHelp")} type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <CheckField label={t(`consent.${channel}`)} checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <Button type="submit" variant="primary" disabled={!consent || !phone.trim() || add.isPending}>
            {t("addNumber")}
          </Button>
        </form>
      ) : (
        <div className="notif-actions">
          <Button onClick={() => revoke.mutate()} disabled={revoke.isPending}>
            {t("revoke")}
          </Button>
          <Button variant="danger" onClick={() => remove.mutate()} disabled={remove.isPending}>
            {t("delete")}
          </Button>
        </div>
      )}
      {!hasNumber && contact.revokedAt ? (
        <Button variant="ghost" onClick={() => remove.mutate()} disabled={remove.isPending}>
          {t("deleteHistory")}
        </Button>
      ) : null}
    </section>
  );
}

function PreferencesCard({ contacts }: { contacts: ContactView[] }) {
  const t = useTranslations("shell.notif");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const prefs = useQuery({ queryKey: ["me", "notification-preferences"], queryFn: ({ signal }) => fetchPreferences(signal) });
  const save = useMutation({
    mutationFn: savePreferences,
    onSuccess: (r) => {
      queryClient.setQueryData(["me", "notification-preferences"], r);
      notify(t("savedToast"));
    },
  });
  if (prefs.isPending) return <LoadingState rows={4} />;
  if (prefs.isError) return <ErrorState onRetry={() => prefs.refetch()} />;
  const items = prefs.data.items;
  const find = (event: PreferenceEvent, channel: UserChannel) => items.find((p) => p.event === event && p.channel === channel) as GatewayPreferenceView;
  const usable = (channel: UserChannel) => channel === "email" || contacts.some((c) => c.channel === channel && c.verified);

  return (
    <section className="ui-card" aria-labelledby="prefs-title">
      <h3 id="prefs-title">{t("prefsTitle")}</h3>
      <p className="small">{t("prefsHelp")}</p>
      <div className="ui-tablewrap">
        <table className="ui-table notif-matrix">
          <caption className="sr-only">{t("prefsTitle")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("event")}</th>
              {USER_CHANNELS.map((c) => (
                <th key={c} scope="col">
                  {t(`channels.${c}`)}
                </th>
              ))}
              <th scope="col">{t("digest")}</th>
            </tr>
          </thead>
          <tbody>
            {PREFERENCE_EVENTS.map((event) => (
              <tr key={event}>
                <th scope="row">{t(`events.${event}`)}</th>
                {USER_CHANNELS.map((channel) => {
                  const p = find(event, channel);
                  return (
                    <td key={channel}>
                      <input
                        type="checkbox"
                        aria-label={t("toggleLabel", { event: t(`events.${event}`), channel: t(`channels.${channel}`) })}
                        checked={p?.enabled ?? false}
                        disabled={save.isPending || (!usable(channel) && !p?.enabled)}
                        onChange={(e) => save.mutate([{ event, channel, enabled: e.target.checked }])}
                      />
                    </td>
                  );
                })}
                <td>
                  <select
                    className="ui-input"
                    aria-label={t("digestLabel", { event: t(`events.${event}`) })}
                    value={find(event, "email")?.digest ?? "immediate"}
                    disabled={save.isPending}
                    onChange={(e) => save.mutate(USER_CHANNELS.map((channel) => ({ event, channel, enabled: find(event, channel)?.enabled ?? false, digest: e.target.value as DigestMode })))}
                  >
                    {DIGEST_MODES.map((d) => (
                      <option key={d} value={d}>
                        {t(`digestModes.${d}`)}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small">{t("criticalNote")}</p>
    </section>
  );
}

export function MyNotifications() {
  const t = useTranslations("shell.notif");
  const contacts = useQuery({ queryKey: ["me", "contacts"], queryFn: ({ signal }) => fetchContacts(signal) });
  return (
    <div className="notif-stack">
      <h1>{t("title")}</h1>
      <p>{t("intro")}</p>
      {contacts.isPending ? (
        <LoadingState rows={3} />
      ) : contacts.isError ? (
        <ErrorState onRetry={() => contacts.refetch()} />
      ) : (
        <>
          {CONTACT_CHANNELS.map((c: ContactChannel) => (
            <ContactCard key={c} contact={contacts.data.items.find((x) => x.channel === c) as ContactView} />
          ))}
          <PreferencesCard contacts={contacts.data.items} />
        </>
      )}
    </div>
  );
}
