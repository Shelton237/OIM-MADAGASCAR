"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BROADCAST_EVENTS,
  GATEWAY_CHANNELS,
  OUTBOX_STATUSES,
  PROVIDER_SECRETS,
  type ChannelInput,
  type ChannelView,
  type ConfigurableProvider,
  type GatewayChannel,
  type OutboxStatus,
} from "@mdp/shared";
import { ApiError } from "@/features/shell/lib/api";
import { Button, IconButton } from "@/features/shell/ui/Button";
import { ConfirmDialog } from "@/features/shell/ui/ConfirmDialog";
import { CheckGlyph, EditGlyph, PlusGlyph, SendGlyph, TrashGlyph } from "@/features/shell/ui/Glyph";
import { CheckField, FormError, SelectField, TextField } from "@/features/shell/ui/Fields";
import { ErrorState, LoadingState } from "@/features/shell/ui/States";
import { Banner, StatusTag } from "@/features/shell/ui/Tags";
import { useToast } from "@/features/shell/ui/Toast";
import "./notifications.css";
import { createChannel, deleteChannel, fetchChannels, fetchDeliveries, fetchSettings, saveSettings, testChannel, testEmail, updateChannel } from "./api";

/**
 * Administration > Notifications (ADR-0021): channels and providers (secrets write-only), WhatsApp templates, quiet
 * hours, monthly caps and usage, escalation delay, digest hour, test messages and the delivery log (metadata only).
 */

const PROVIDERS: ConfigurableProvider[] = ["teams_workflow", "webhook_hmac", "twilio", "befiana", "http_json", "meta_cloud"];

/** "guided" fields exist only in the form: they are turned into the WhatsApp templates map when saving. */
type FieldKind = "text" | "number" | "json" | "textarea" | "events" | "guided";
const FIELDS: Record<ConfigurableProvider, { key: string; kind: FieldKind }[]> = {
  teams_workflow: [{ key: "events", kind: "events" }],
  webhook_hmac: [
    { key: "url", kind: "text" },
    { key: "events", kind: "events" },
  ],
  twilio: [
    { key: "baseUrl", kind: "text" },
    { key: "accountSid", kind: "text" },
    { key: "from", kind: "text" },
    { key: "messagingServiceSid", kind: "text" },
    { key: "unitCost", kind: "number" },
  ],
  http_json: [
    { key: "url", kind: "text" },
    { key: "headers", kind: "json" },
    { key: "bodyTemplate", kind: "textarea" },
    { key: "from", kind: "text" },
    { key: "messageIdPath", kind: "text" },
    { key: "unitCost", kind: "number" },
  ],
  befiana: [
    { key: "baseUrl", kind: "text" },
    { key: "unitCost", kind: "number" },
  ],
  meta_cloud: [
    { key: "apiVersion", kind: "text" },
    { key: "phoneNumberId", kind: "text" },
    { key: "waAlertTemplate", kind: "guided" },
    { key: "waLanguage", kind: "guided" },
    { key: "waCodeTemplate", kind: "guided" },
    { key: "templates", kind: "json" },
    { key: "unitCost", kind: "number" },
  ],
};

/** Events served by the single "alerts" template of the guided WhatsApp fields (body: title, then link). */
const WA_ALERT_EVENTS = ["alert_raised", "alert_repeated", "alert_escalated", "channel_test"] as const;
type WaTemplate = { name?: string; language?: string; params?: string[]; codeButton?: boolean };

/** Templates map built from the guided fields: one approved template for the alerts, one optional for the code. */
export function guidedWhatsappTemplates(alert: string, language: string, code: string): Record<string, WaTemplate> {
  const lang = language.trim() || "fr";
  const out: Record<string, WaTemplate> = {};
  if (alert.trim()) for (const ev of WA_ALERT_EVENTS) out[ev] = { name: alert.trim(), language: lang, params: ["title", "link"] };
  if (code.trim()) out.contact_verification = { name: code.trim(), language: lang, params: ["code"], codeButton: true };
  return out;
}

function sameTemplate(a: WaTemplate | undefined, b: WaTemplate | undefined): boolean {
  if (!a || !b) return false;
  return a.name === b.name && (a.language ?? "auto") === (b.language ?? "auto") && (a.params ?? []).join() === (b.params ?? []).join() && Boolean(a.codeButton) === Boolean(b.codeButton);
}

/** Stored templates split into the guided values and what they do not cover (kept as JSON under "advanced"). */
export function splitWhatsappTemplates(stored: Record<string, WaTemplate> | undefined): { alert: string; language: string; code: string; extra: Record<string, WaTemplate> } {
  const all = stored ?? {};
  const alert = all.alert_raised?.name ?? "";
  const code = all.contact_verification?.codeButton ? (all.contact_verification.name ?? "") : "";
  const language = (alert ? all.alert_raised?.language : all.contact_verification?.language) ?? "fr";
  const guided = guidedWhatsappTemplates(alert, language, code);
  const extra: Record<string, WaTemplate> = {};
  for (const [ev, tpl] of Object.entries(all)) if (!sameTemplate(guided[ev], tpl)) extra[ev] = tpl;
  return { alert, language, code, extra };
}

interface FormState {
  provider: ConfigurableProvider;
  name: string;
  enabled: boolean;
  fields: Record<string, string>;
  events: string[];
  secrets: Record<string, string>;
  cap: string;
  quietStart: string;
  quietEnd: string;
  quietTz: string;
}

function initialForm(c: ChannelView | null, provider: ConfigurableProvider = "teams_workflow"): FormState {
  const p = c?.provider ?? provider;
  const fields: Record<string, string> = {};
  for (const f of FIELDS[p]) {
    const v = c?.settings[f.key];
    if (f.kind === "events" || f.kind === "guided") continue;
    fields[f.key] = v === undefined || v === null ? "" : f.kind === "json" ? JSON.stringify(v, null, 2) : String(v);
  }
  if (p === "meta_cloud") {
    const split = splitWhatsappTemplates(c?.settings.templates as Record<string, WaTemplate> | undefined);
    fields.waAlertTemplate = split.alert;
    fields.waLanguage = split.language;
    fields.waCodeTemplate = split.code;
    fields.templates = Object.keys(split.extra).length > 0 ? JSON.stringify(split.extra, null, 2) : "";
  }
  return {
    provider: p,
    name: c?.name ?? "",
    enabled: c?.enabled ?? false,
    fields,
    events: (c?.settings.events as string[] | undefined) ?? ["alert_raised", "alert_escalated", "ingestion_failure"],
    secrets: {},
    cap: c?.monthlyCapUnits === null || c?.monthlyCapUnits === undefined ? "" : String(c.monthlyCapUnits),
    quietStart: c?.quietHours?.start ?? "",
    quietEnd: c?.quietHours?.end ?? "",
    quietTz: c?.quietHours?.tz ?? "Indian/Antananarivo",
  };
}

function toBody(f: FormState): ChannelInput {
  const settings: Record<string, unknown> = {};
  for (const spec of FIELDS[f.provider]) {
    if (spec.kind === "events") settings.events = f.events;
    else if (spec.kind === "guided") continue;
    else {
      const raw = f.fields[spec.key]?.trim() ?? "";
      if (!raw) continue;
      settings[spec.key] = spec.kind === "number" ? Number(raw.replace(",", ".")) : spec.kind === "json" ? JSON.parse(raw) : raw;
    }
  }
  // WhatsApp: the guided fields give the usual templates; the advanced JSON adds or overrides single events.
  if (f.provider === "meta_cloud")
    settings.templates = { ...guidedWhatsappTemplates(f.fields.waAlertTemplate ?? "", f.fields.waLanguage ?? "", f.fields.waCodeTemplate ?? ""), ...((settings.templates as Record<string, WaTemplate> | undefined) ?? {}) };
  const secrets: Record<string, string> = {};
  for (const [k, v] of Object.entries(f.secrets)) if (v.trim()) secrets[k] = v.trim();
  return {
    provider: f.provider,
    name: f.name.trim(),
    enabled: f.enabled,
    settings,
    secrets,
    monthlyCapUnits: f.cap.trim() ? Number(f.cap.replace(",", ".")) : null,
    quietHours: f.quietStart && f.quietEnd ? { start: f.quietStart, end: f.quietEnd, tz: f.quietTz || "Indian/Antananarivo" } : null,
  };
}

function ChannelForm({ channel, onDone }: { channel: ChannelView | null; onDone: () => void }) {
  const t = useTranslations("adm.notif");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [form, setForm] = useState<FormState>(() => initialForm(channel));
  const [error, setError] = useState<string | null>(null);
  // Folded unless the stored channel already uses a cap or quiet hours.
  const [limitsOpen] = useState(() => Boolean(form.cap || form.quietStart || form.quietEnd));
  const set = (patch: Partial<FormState>) => setForm({ ...form, ...patch });

  const save = useMutation({
    mutationFn: async () => {
      const body = toBody(form);
      if (!channel) return createChannel(body);
      const { provider: _provider, ...patch } = body;
      void _provider;
      return updateChannel(channel.id, patch);
    },
    onSuccess: () => {
      notify(t("saved"));
      void queryClient.invalidateQueries({ queryKey: ["admin", "notif-channels"] });
      onDone();
    },
    onError: (e) => {
      if (e instanceof SyntaxError) setError(t("jsonInvalid"));
      else if (e instanceof ApiError && e.message === "credentials_required") setError(t("credentialsRequired"));
      else if (e instanceof ApiError && e.code === "conflict") setError(t("conflict"));
      else if (e instanceof ApiError && e.code === "validation_failed") setError(t("invalid"));
      else setError(t("failed"));
    },
  });

  const secretNames = PROVIDER_SECRETS[form.provider] as readonly string[];
  return (
    <form
      className="ui-card"
      aria-labelledby="notif-form-title"
      onSubmit={(e) => {
        e.preventDefault();
        if (form.name.trim()) save.mutate();
      }}
    >
      <h3 id="notif-form-title">{channel ? t("editTitle", { name: channel.name }) : t("addTitle")}</h3>
      {error ? <FormError>{error}</FormError> : null}
      {!channel ? (
        <SelectField label={t("provider")} value={form.provider} onChange={(e) => setForm(initialForm(null, e.target.value as ConfigurableProvider))}>
          {PROVIDERS.map((p) => (
            <option key={p} value={p}>
              {t(`providers.${p}`)}
            </option>
          ))}
        </SelectField>
      ) : null}
      <p className="small">{t(`providerHelp.${form.provider}`)}</p>
      <TextField label={t("name")} value={form.name} required maxLength={100} onChange={(e) => set({ name: e.target.value })} />
      <CheckField label={t("enabled")} checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
      {FIELDS[form.provider].map((f) =>
        f.kind === "events" ? (
          <fieldset key={f.key} className="ui-field">
            <legend className="ui-label">{t("fields.events")}</legend>
            <div className="ui-check-grid">
              {BROADCAST_EVENTS.map((ev) => (
                <CheckField
                  key={ev}
                  label={t(`events.${ev}`)}
                  checked={form.events.includes(ev)}
                  onChange={(e) => set({ events: e.target.checked ? [...form.events, ev] : form.events.filter((x) => x !== ev) })}
                />
              ))}
            </div>
          </fieldset>
        ) : f.kind === "guided" ? (
          <TextField
            key={f.key}
            label={t(`fields.${f.key}`)}
            help={t(`fieldHelp.${f.key}`)}
            autoComplete="off"
            spellCheck={false}
            value={form.fields[f.key] ?? ""}
            onChange={(e) => set({ fields: { ...form.fields, [f.key]: e.target.value } })}
          />
        ) : f.key === "templates" ? (
          <details key={f.key} className="ui-details">
            <summary>{t("advanced")}</summary>
            <div className="ui-field">
              <label className="ui-label" htmlFor={`notif-${f.key}`}>
                {t(`fields.${f.key}`)}
              </label>
              <textarea
                id={`notif-${f.key}`}
                className="ui-input"
                rows={6}
                spellCheck={false}
                value={form.fields[f.key] ?? ""}
                aria-describedby={`notif-${f.key}-help`}
                onChange={(e) => set({ fields: { ...form.fields, [f.key]: e.target.value } })}
              />
              <span id={`notif-${f.key}-help`} className="ui-help">
                {t(`fieldHelp.${f.key}`)}
              </span>
            </div>
          </details>
        ) : f.kind === "json" || f.kind === "textarea" ? (
          <div key={f.key} className="ui-field">
            <label className="ui-label" htmlFor={`notif-${f.key}`}>
              {t(`fields.${f.key}`)}
            </label>
            <textarea
              id={`notif-${f.key}`}
              className="ui-input"
              rows={6}
              spellCheck={false}
              value={form.fields[f.key] ?? ""}
              aria-describedby={`notif-${f.key}-help`}
              onChange={(e) => set({ fields: { ...form.fields, [f.key]: e.target.value } })}
            />
            <span id={`notif-${f.key}-help`} className="ui-help">
              {t(`fieldHelp.${f.key}`)}
            </span>
          </div>
        ) : (
          <TextField
            key={f.key}
            label={t(`fields.${f.key}`)}
            inputMode={f.kind === "number" ? "decimal" : undefined}
            autoComplete="off"
            spellCheck={false}
            value={form.fields[f.key] ?? ""}
            onChange={(e) => set({ fields: { ...form.fields, [f.key]: e.target.value } })}
          />
        ),
      )}
      <fieldset className="ui-field">
        <legend className="ui-label">{t("secretsTitle")}</legend>
        <p className="small">{t("secretsHelp")}</p>
        {secretNames.map((k) => (
          <TextField
            key={k}
            label={t(`secrets.${k}`)}
            type="password"
            autoComplete="new-password"
            help={channel && k in channel.secrets ? (channel.secrets[k] ? t("secretSavedHint", { last4: channel.secrets[k] as string }) : t("secretSaved")) : t("secretNone")}
            value={form.secrets[k] ?? ""}
            onChange={(e) => set({ secrets: { ...form.secrets, [k]: e.target.value } })}
          />
        ))}
      </fieldset>
      <details className="ui-details" open={limitsOpen}>
        <summary>{t("limits")}</summary>
        <TextField label={t("cap")} help={t("capHelp")} inputMode="decimal" value={form.cap} onChange={(e) => set({ cap: e.target.value })} />
        <fieldset className="ui-field">
          <legend className="ui-label">{t("quietTitle")}</legend>
          <p className="small">{t("quietHelp")}</p>
          <div className="ui-form-grid">
            <TextField label={t("quietStart")} type="time" value={form.quietStart} onChange={(e) => set({ quietStart: e.target.value })} />
            <TextField label={t("quietEnd")} type="time" value={form.quietEnd} onChange={(e) => set({ quietEnd: e.target.value })} />
            <TextField label={t("timezone")} value={form.quietTz} onChange={(e) => set({ quietTz: e.target.value })} />
          </div>
        </fieldset>
      </details>
      {channel?.provider === "meta_cloud" ? <p className="small">{t("whatsappWebhook", { url: `${typeof window !== "undefined" ? window.location.origin : ""}/api/core/notifications/webhooks/whatsapp/${channel.id}` })}</p> : null}
      <div className="notif-actions">
        <Button type="submit" variant="primary" disabled={!form.name.trim() || save.isPending}>
          <CheckGlyph />
          {t("save")}
        </Button>
        <Button onClick={onDone}>{t("cancel")}</Button>
      </div>
    </form>
  );
}

function SettingsCard() {
  const t = useTranslations("adm.notif");
  const { notify } = useToast();
  const q = useQuery({ queryKey: ["admin", "notif-settings"], queryFn: ({ signal }) => fetchSettings(signal) });
  const [escalation, setEscalation] = useState<string | null>(null);
  const [digestHour, setDigestHour] = useState<string | null>(null);
  const [tz, setTz] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (q.data && escalation === null) {
      setEscalation(q.data.escalationMinutes === null ? "" : String(q.data.escalationMinutes));
      setDigestHour(String(q.data.digestHour));
      setTz(q.data.timezone);
    }
  }, [q.data, escalation]);
  const save = useMutation({
    mutationFn: () => saveSettings({ escalationMinutes: escalation?.trim() ? Number(escalation) : null, digestHour: Number(digestHour), timezone: tz ?? "Indian/Antananarivo" }),
    onSuccess: () => {
      setError(null);
      notify(t("saved"));
    },
    onError: () => setError(t("invalid")),
  });
  const mail = useMutation({ mutationFn: testEmail, onSuccess: () => notify(t("testQueued")), onError: () => notify(t("failed")) });
  if (q.isPending || escalation === null) return q.isError ? <ErrorState onRetry={() => q.refetch()} /> : <LoadingState rows={3} />;
  return (
    <form
      className="ui-card"
      aria-labelledby="notif-settings-title"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h3 id="notif-settings-title">{t("settingsTitle")}</h3>
      {error ? <FormError>{error}</FormError> : null}
      <p>
        {t("smtpLabel")}{" "}
        {q.data?.smtpConfigured ? <StatusTag tone="success">{t("smtpOn")}</StatusTag> : <StatusTag tone="warning">{t("smtpOff")}</StatusTag>}{" "}
        <Button size="sm" onClick={() => mail.mutate()} disabled={mail.isPending}>
          {t("testEmail")}
        </Button>
      </p>
      <TextField label={t("escalation")} help={t("escalationHelp")} inputMode="numeric" value={escalation} onChange={(e) => setEscalation(e.target.value.replace(/\D/g, ""))} />
      <TextField label={t("digestHour")} inputMode="numeric" value={digestHour ?? ""} onChange={(e) => setDigestHour(e.target.value.replace(/\D/g, ""))} />
      <TextField label={t("timezone")} value={tz ?? ""} onChange={(e) => setTz(e.target.value)} />
      <Button type="submit" variant="primary" disabled={save.isPending}>
        {t("save")}
      </Button>
    </form>
  );
}

function ChannelsCard() {
  const t = useTranslations("adm.notif");
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const [editing, setEditing] = useState<ChannelView | "new" | null>(null);
  const [removing, setRemoving] = useState<ChannelView | null>(null);
  const q = useQuery({ queryKey: ["admin", "notif-channels"], queryFn: ({ signal }) => fetchChannels(signal) });
  const test = useMutation({
    mutationFn: testChannel,
    onSuccess: () => notify(t("testQueued")),
    onError: (e) => notify(e instanceof ApiError && e.message === "no_verified_contact" ? t("testNoContact") : e instanceof ApiError && e.message === "channel_disabled" ? t("testDisabled") : t("failed")),
  });
  const remove = useMutation({
    mutationFn: deleteChannel,
    onSuccess: () => {
      setRemoving(null);
      notify(t("deleted"));
      void queryClient.invalidateQueries({ queryKey: ["admin", "notif-channels"] });
    },
  });
  if (editing) return <ChannelForm channel={editing === "new" ? null : editing} onDone={() => setEditing(null)} />;
  return (
    <section className="ui-card" aria-labelledby="notif-channels-title">
      <h3 id="notif-channels-title">{t("channelsTitle")}</h3>
      <p className="small">{t("channelsHelp")}</p>
      {q.isPending ? (
        <LoadingState rows={3} />
      ) : q.isError ? (
        <ErrorState onRetry={() => q.refetch()} />
      ) : q.data.items.length === 0 ? (
        <p className="small">{t("noChannel")}</p>
      ) : (
        <div className="ui-tablewrap">
          <table className="ui-table">
            <caption className="sr-only">{t("channelsTitle")}</caption>
            <thead>
              <tr>
                <th scope="col">{t("name")}</th>
                <th scope="col">{t("provider")}</th>
                <th scope="col">{t("state")}</th>
                <th scope="col">{t("usage")}</th>
                <th scope="col">{t("actions")}</th>
              </tr>
            </thead>
            <tbody>
              {q.data.items.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td>{t(`providers.${c.provider}`)}</td>
                  <td>{c.enabled ? <StatusTag tone="success">{t("on")}</StatusTag> : <StatusTag tone="neutral">{t("off")}</StatusTag>}</td>
                  <td>
                    {c.monthlyCapUnits === null
                      ? t("usageNoCap", { units: c.usage.units, messages: c.usage.messages })
                      : t("usageCap", { units: c.usage.units, cap: c.monthlyCapUnits, messages: c.usage.messages })}
                    {c.monthlyCapUnits !== null && c.usage.units >= c.monthlyCapUnits ? (
                      <>
                        {" "}
                        <StatusTag tone="danger">{t("capReached")}</StatusTag>
                      </>
                    ) : null}
                  </td>
                  <td>
                    <div className="notif-actions">
                      <IconButton label={t("editLabel", { name: c.name })} onClick={() => setEditing(c)}>
                        <EditGlyph size={16} />
                      </IconButton>
                      <IconButton label={t("testLabel", { name: c.name })} onClick={() => test.mutate(c.id)} disabled={!c.enabled || test.isPending}>
                        <SendGlyph size={16} />
                      </IconButton>
                      <IconButton variant="danger" label={t("deleteLabel", { name: c.name })} onClick={() => setRemoving(c)}>
                        <TrashGlyph size={16} />
                      </IconButton>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Button variant="primary" onClick={() => setEditing("new")}>
        <PlusGlyph />
        {t("add")}
      </Button>
    {removing ? (
        <ConfirmDialog
          title={t("deleteTitle")}
          confirmLabel={t("delete")}
          danger
          busy={remove.isPending}
          error={remove.isError ? t("failed") : null}
          onCancel={() => {
            remove.reset();
            setRemoving(null);
          }}
          onConfirm={() => remove.mutate(removing.id)}
        >
          {t("deleteBody", { name: removing.name })}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

const PAGE = 50;

function DeliveryLog() {
  const t = useTranslations("adm.notif");
  const [status, setStatus] = useState<OutboxStatus | "">("");
  const [channel, setChannel] = useState<GatewayChannel | "">("");
  const [offset, setOffset] = useState(0);
  const q = useQuery({ queryKey: ["admin", "notif-log", status, channel, offset], queryFn: ({ signal }) => fetchDeliveries({ status, channel }, PAGE, offset, signal) });
  return (
    <section className="ui-card" aria-labelledby="notif-log-title">
      <h3 id="notif-log-title">{t("logTitle")}</h3>
      <p className="small">{t("logHelp")}</p>
      <div className="notif-actions">
        <SelectField label={t("logStatus")} value={status} onChange={(e) => {
            setStatus(e.target.value as OutboxStatus | "");
            setOffset(0);
          }}>
          <option value="">{t("all")}</option>
          {OUTBOX_STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`statuses.${s}`)}
            </option>
          ))}
        </SelectField>
        <SelectField label={t("logChannel")} value={channel} onChange={(e) => {
            setChannel(e.target.value as GatewayChannel | "");
            setOffset(0);
          }}>
          <option value="">{t("all")}</option>
          {GATEWAY_CHANNELS.map((c) => (
            <option key={c} value={c}>
              {t(`channels.${c}`)}
            </option>
          ))}
        </SelectField>
      </div>
      {q.isPending ? (
        <LoadingState rows={5} />
      ) : q.isError ? (
        <ErrorState onRetry={() => q.refetch()} />
      ) : (
        <>
          <div className="ui-tablewrap">
            <table className="ui-table">
              <caption className="sr-only">{t("logTitle")}</caption>
              <thead>
                <tr>
                  <th scope="col">{t("logDate")}</th>
                  <th scope="col">{t("logEvent")}</th>
                  <th scope="col">{t("logChannel")}</th>
                  <th scope="col">{t("logRecipient")}</th>
                  <th scope="col">{t("logStatus")}</th>
                  <th scope="col">{t("logDetail")}</th>
                </tr>
              </thead>
              <tbody>
                {q.data.items.map((d) => (
                  <tr key={d.id}>
                    <td>{new Date(d.createdAt).toLocaleString()}</td>
                    <td>
                      {t(`events.${d.event}`)}
                      {d.priority === "critical" ? (
                        <>
                          {" "}
                          <StatusTag tone="danger">{t("critical")}</StatusTag>
                        </>
                      ) : null}
                    </td>
                    <td>{t(`channels.${d.channel}`)}</td>
                    <td>{d.recipient === "external" ? t("external") : d.recipient}</td>
                    <td>
                      {t(`statuses.${d.status}`)}
                      {d.providerStatus ? ` (${d.providerStatus})` : ""}
                    </td>
                    <td className="small">{[d.attempts ? t("attempts", { n: d.attempts }) : null, d.costUnits !== null ? t("cost", { units: d.costUnits }) : null, d.error].filter(Boolean).join(" · ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="notif-actions">
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
              {t("previous")}
            </Button>
            <span className="small">{t("pageInfo", { from: q.data.total ? offset + 1 : 0, to: Math.min(offset + PAGE, q.data.total), total: q.data.total })}</span>
            <Button size="sm" disabled={offset + PAGE >= q.data.total} onClick={() => setOffset(offset + PAGE)}>
              {t("next")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

export function NotificationsAdmin() {
  const t = useTranslations("adm.notif");
  return (
    <div className="notif-stack">
      <h2>{t("title")}</h2>
      <Banner tone="info">{t("intro")}</Banner>
      <SettingsCard />
      <ChannelsCard />
      <DeliveryLog />
    </div>
  );
}
