import {
  createGuardedFetch,
  DeliveryError,
  signWebhook,
  type ChannelAdapter,
  type DispatchChannelConfig,
  type LookupAll,
  type OutboundEnv,
  type OutboundMessage,
  type SendResult,
} from "@mdp/db";
import { befianaLocalNumber, fillTemplate, pickPath, smsSegments, whatsappTemplateSchema, type WhatsappTemplate } from "@mdp/shared";
import type { EmailSender } from "../channels";
import { send, type FetchLike } from "./http";
import { oneLine, renderEmail, shortText, shortTitle, templateVariables } from "./render";

/**
 * Channel adapters of the notification gateway (ADR-0021). Each one is a ChannelAdapter (@mdp/db) driven by the single
 * dispatcher; HTTP adapters use fetch (injected, so tests run against a fake) and are inert until a channel is
 * configured and enabled in Administration > Notifications. E-mail keeps the server SMTP configuration (SMTP_*).
 * Every channel URL is set by an administrator: by default the adapters go through the outbound guard of @mdp/db
 * (HTTPS, public addresses only, no redirect; ADR-0022), never through the global fetch.
 */

/** Label of the outbound guard's refusals for the gateway's channel URLs. */
export const CHANNEL_URL_LABEL = "Notification channel URL";

const unitCost = (config: DispatchChannelConfig) => Number(config.settings.unitCost ?? 1) || 1;

// ---------------------------------------------------------------- e-mail

export class EmailAdapter implements ChannelAdapter {
  readonly channel = "email" as const;
  readonly providers = ["smtp"] as const;
  constructor(
    private readonly sender: Pick<EmailSender, "sendRaw">,
    private readonly baseUrl: string,
  ) {}
  async send(m: OutboundMessage): Promise<SendResult> {
    if (!m.recipient.email) throw new DeliveryError("no_address", true);
    const { subject, text } = renderEmail(m, this.baseUrl);
    await this.sender.sendRaw({ to: [m.recipient.email], subject: oneLine(subject, 250), text });
    return {};
  }
}

// ---------------------------------------------------------------- Microsoft Teams (Workflows / incoming webhook)

/** Adaptive Card posted to a Teams "Workflows" (Power Automate) URL or a legacy incoming webhook. */
export function teamsCard(m: OutboundMessage): Record<string, unknown> {
  const title = m.digest && m.digest.length > 1 ? shortText(m) : shortTitle(m.event, m.payload, m.locale);
  const body: Record<string, unknown>[] = [
    { type: "TextBlock", text: title, weight: "Bolder", size: "Medium", wrap: true, ...(m.priority === "critical" ? { color: "Attention" } : {}) },
  ];
  if (m.digest && m.digest.length > 1) for (const d of m.digest.slice(0, 20)) body.push({ type: "TextBlock", text: `- ${shortTitle(d.event, d.payload, m.locale)}`, wrap: true });
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body,
          actions: [{ type: "Action.OpenUrl", title: m.locale === "en" ? "Open in MDP" : "Ouvrir dans MDP", url: m.link }],
        },
      },
    ],
  };
}

export class TeamsAdapter implements ChannelAdapter {
  readonly channel = "teams" as const;
  readonly providers = ["teams_workflow"] as const;
  constructor(private readonly fetchImpl: FetchLike) {}
  async send(m: OutboundMessage, config: DispatchChannelConfig): Promise<SendResult> {
    const url = config.secrets.url;
    if (!url || !/^https:\/\//i.test(url)) throw new DeliveryError("teams_url_missing", true);
    await send(this.fetchImpl, url, { headers: { "content-type": "application/json" }, body: JSON.stringify(teamsCard(m)) });
    return {};
  }
}

// ---------------------------------------------------------------- generic signed webhook

export function webhookBody(m: OutboundMessage, now: Date): Record<string, unknown> {
  return {
    id: m.outboxIds.join(","),
    event: m.event,
    source: m.source,
    priority: m.priority,
    title: shortTitle(m.event, m.payload, m.locale),
    text: shortText(m),
    link: m.link,
    occurredAt: now.toISOString(),
    ...(m.digest && m.digest.length > 1 ? { items: m.digest.map((d) => ({ event: d.event, title: shortTitle(d.event, d.payload, m.locale), link: d.link })) } : {}),
  };
}

export class WebhookAdapter implements ChannelAdapter {
  readonly channel = "webhook" as const;
  readonly providers = ["webhook_hmac"] as const;
  constructor(
    private readonly fetchImpl: FetchLike,
    private readonly clock: () => Date = () => new Date(),
  ) {}
  async send(m: OutboundMessage, config: DispatchChannelConfig): Promise<SendResult> {
    const url = String(config.settings.url ?? "");
    const secret = config.secrets.signingSecret;
    if (!url || !secret) throw new DeliveryError("webhook_not_configured", true);
    const now = this.clock();
    const body = JSON.stringify(webhookBody(m, now));
    const ts = String(Math.floor(now.getTime() / 1000));
    await send(this.fetchImpl, url, {
      headers: { "content-type": "application/json", "x-mdp-event": m.event, "x-mdp-timestamp": ts, "x-mdp-signature": signWebhook(secret, ts, body) },
      body,
    });
    return {};
  }
}

// ---------------------------------------------------------------- SMS: Twilio-compatible Messages API

export class TwilioSmsAdapter implements ChannelAdapter {
  readonly channel = "sms" as const;
  readonly providers = ["twilio"] as const;
  constructor(
    private readonly fetchImpl: FetchLike,
    private readonly baseUrl: string,
  ) {}
  estimateCost(m: OutboundMessage, config: DispatchChannelConfig): number {
    return smsSegments(shortText(m)) * unitCost(config);
  }
  async send(m: OutboundMessage, config: DispatchChannelConfig): Promise<SendResult> {
    const s = config.settings as { baseUrl?: string; accountSid?: string; from?: string; messagingServiceSid?: string; statusCallback?: boolean };
    const token = config.secrets.authToken;
    if (!s.accountSid || !token) throw new DeliveryError("twilio_not_configured", true);
    if (!m.recipient.phone) throw new DeliveryError("no_verified_contact", true);
    const form = new URLSearchParams({ To: m.recipient.phone, Body: shortText(m) });
    if (s.messagingServiceSid) form.set("MessagingServiceSid", s.messagingServiceSid);
    else if (s.from) form.set("From", s.from);
    else throw new DeliveryError("twilio_sender_missing", true);
    if (s.statusCallback !== false && config.id) form.set("StatusCallback", `${this.baseUrl.replace(/\/$/, "")}/api/core/notifications/webhooks/twilio/${config.id}`);
    const url = `${(s.baseUrl ?? "https://api.twilio.com").replace(/\/$/, "")}/2010-04-01/Accounts/${encodeURIComponent(s.accountSid)}/Messages.json`;
    const res = await send(this.fetchImpl, url, {
      headers: { "content-type": "application/x-www-form-urlencoded", authorization: `Basic ${Buffer.from(`${s.accountSid}:${token}`).toString("base64")}` },
      body: form.toString(),
    });
    const j = (res.json ?? {}) as { sid?: string; status?: string; num_segments?: string | number };
    const segments = Number(j.num_segments);
    return {
      providerMessageId: typeof j.sid === "string" ? j.sid : null,
      providerStatus: typeof j.status === "string" ? j.status : null,
      costUnits: (Number.isFinite(segments) && segments > 0 ? segments : smsSegments(shortText(m))) * unitCost(config),
    };
  }
}

// ---------------------------------------------------------------- SMS: configurable HTTP JSON (local aggregators)

/**
 * Headers an administrator may not set on an HTTP JSON channel: they would change the target virtual host, carry a
 * session or impersonate a reverse proxy (`x-forwarded-*`). Compared in lower case.
 */
export function isForbiddenHttpJsonHeader(name: string): boolean {
  const n = name.trim().toLowerCase();
  return n === "host" || n === "cookie" || n.startsWith("x-forwarded-");
}

export class HttpJsonSmsAdapter implements ChannelAdapter {
  readonly channel = "sms" as const;
  readonly providers = ["http_json"] as const;
  constructor(private readonly fetchImpl: FetchLike) {}
  estimateCost(m: OutboundMessage, config: DispatchChannelConfig): number {
    return smsSegments(shortText(m)) * unitCost(config);
  }
  /** Request built from the channel settings; exported for the console's preview and the tests. */
  static build(m: OutboundMessage, config: DispatchChannelConfig): { url: string; method: string; headers: Record<string, string>; body: string } {
    const s = config.settings as { url?: string; method?: string; headers?: Record<string, string>; bodyTemplate?: string; from?: string };
    if (!s.url || !s.bodyTemplate) throw new DeliveryError("http_json_not_configured", true);
    const vars = { ...templateVariables(m), to: m.recipient.phone ?? "", from: s.from ?? "", secret: config.secrets.secret ?? "" };
    const body = fillTemplate(s.bodyTemplate, vars, { json: true });
    try {
      JSON.parse(body);
    } catch {
      throw new DeliveryError("http_json_invalid_body", true);
    }
    const headers: Record<string, string> = { "content-type": "application/json" };
    for (const [k, v] of Object.entries(s.headers ?? {})) {
      const name = k.trim().toLowerCase();
      if (isForbiddenHttpJsonHeader(name)) throw new DeliveryError(`http_json_forbidden_header:${name}`, true, "http_json_forbidden_header");
      headers[name] = oneLine(fillTemplate(v, vars), 1000);
    }
    return { url: s.url, method: s.method ?? "POST", headers, body };
  }
  async send(m: OutboundMessage, config: DispatchChannelConfig): Promise<SendResult> {
    if (!m.recipient.phone) throw new DeliveryError("no_verified_contact", true);
    const req = HttpJsonSmsAdapter.build(m, config);
    const res = await send(this.fetchImpl, req.url, { method: req.method, headers: req.headers, body: req.body });
    return { providerMessageId: pickPath(res.json, config.settings.messageIdPath as string | undefined), costUnits: this.estimateCost(m, config) };
  }
}

// ---------------------------------------------------------------- SMS: BEFIANA (Madagascar)

/**
 * BEFIANA "smsko" v1 API: POST /api/smsko/v1/send/ with the raw API key in Authorization (no "Bearer") and
 * { phone_number, message }, the number being national (nine digits, no country code, no leading zero).
 * The sender name is the one approved for the BEFIANA account; it is not chosen per message.
 */
export class BefianaSmsAdapter implements ChannelAdapter {
  readonly channel = "sms" as const;
  readonly providers = ["befiana"] as const;
  constructor(private readonly fetchImpl: FetchLike) {}
  estimateCost(m: OutboundMessage, config: DispatchChannelConfig): number {
    return smsSegments(shortText(m)) * unitCost(config);
  }
  async send(m: OutboundMessage, config: DispatchChannelConfig): Promise<SendResult> {
    const key = config.secrets.apiKey;
    if (!key) throw new DeliveryError("befiana_not_configured", true);
    if (!m.recipient.phone) throw new DeliveryError("no_verified_contact", true);
    const number = befianaLocalNumber(m.recipient.phone);
    if (!number) throw new DeliveryError("befiana_unsupported_number", true, "befiana_unsupported_number");
    const base = String(config.settings.baseUrl ?? "https://api.befiana.cloud").replace(/\/+$/, "");
    const res = await send(this.fetchImpl, `${base}/api/smsko/v1/send/`, {
      headers: { "content-type": "application/json", authorization: key },
      body: JSON.stringify({ phone_number: number, message: shortText(m) }),
    });
    // BEFIANA may answer 200 with an "error" member: never a success, and never echoed (it may repeat the number).
    if (res.json && typeof res.json === "object" && "error" in res.json && (res.json as { error?: unknown }).error)
      throw new DeliveryError("befiana_rejected", true, "befiana_rejected");
    return { providerMessageId: pickPath(res.json, "id") ?? pickPath(res.json, "message_id") ?? undefined, costUnits: this.estimateCost(m, config) };
  }
}

// ---------------------------------------------------------------- WhatsApp Cloud API (Meta)

/** WhatsApp template parameters: no line break, no tab, at most 4 consecutive spaces, bounded length. */
const waParam = (s: string) => oneLine(s, 1000) || "-";

export function whatsappPayload(m: OutboundMessage, config: DispatchChannelConfig): Record<string, unknown> {
  const templates = (config.settings.templates ?? {}) as Record<string, unknown>;
  const raw = templates[m.event];
  const parsed = raw ? whatsappTemplateSchema.safeParse(raw) : null;
  if (!parsed?.success) throw new DeliveryError(`whatsapp_template_missing:${m.event}`, true, "template_missing");
  const tpl: WhatsappTemplate = parsed.data;
  if (!m.recipient.phone) throw new DeliveryError("no_verified_contact", true);
  const vars = templateVariables(m);
  const components: Record<string, unknown>[] = [];
  if (tpl.params.length) components.push({ type: "body", parameters: tpl.params.map((p) => ({ type: "text", text: waParam(vars[p]) })) });
  if (tpl.codeButton && m.code) components.push({ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: m.code }] });
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: m.recipient.phone.replace(/^\+/, ""),
    type: "template",
    template: { name: tpl.name, language: { code: tpl.language === "auto" ? m.locale : tpl.language }, ...(components.length ? { components } : {}) },
  };
}

export class WhatsAppCloudAdapter implements ChannelAdapter {
  readonly channel = "whatsapp" as const;
  readonly providers = ["meta_cloud"] as const;
  constructor(
    private readonly fetchImpl: FetchLike,
    private readonly graphBase = "https://graph.facebook.com",
  ) {}
  estimateCost(_m: OutboundMessage, config: DispatchChannelConfig): number {
    return unitCost(config);
  }
  async send(m: OutboundMessage, config: DispatchChannelConfig): Promise<SendResult> {
    const s = config.settings as { apiVersion?: string; phoneNumberId?: string };
    const token = config.secrets.accessToken;
    if (!s.phoneNumberId || !token) throw new DeliveryError("whatsapp_not_configured", true);
    const url = `${this.graphBase}/${s.apiVersion ?? "v21.0"}/${encodeURIComponent(s.phoneNumberId)}/messages`;
    const res = await send(this.fetchImpl, url, {
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(whatsappPayload(m, config)),
    });
    const j = (res.json ?? {}) as { messages?: { id?: string; message_status?: string }[] };
    return { providerMessageId: j.messages?.[0]?.id ?? null, providerStatus: j.messages?.[0]?.message_status ?? "accepted", costUnits: unitCost(config) };
  }
}

// ---------------------------------------------------------------- registry

export interface AdapterDeps {
  /** Tests only: replaces the outbound guard. */
  fetchImpl?: FetchLike;
  /** Resolver and environment of the default outbound guard (tests inject a resolver). */
  lookup?: LookupAll;
  env?: OutboundEnv;
  email?: Pick<EmailSender, "sendRaw"> | null;
  baseUrl: string;
}

/** Every adapter; the dispatcher only uses one when its channel is configured (and e-mail when SMTP_HOST is set). */
export function buildAdapters(deps: AdapterDeps): ChannelAdapter[] {
  const f: FetchLike = deps.fetchImpl ?? createGuardedFetch({ label: CHANNEL_URL_LABEL, lookup: deps.lookup, env: deps.env });
  const list: ChannelAdapter[] = [new TeamsAdapter(f), new WebhookAdapter(f), new TwilioSmsAdapter(f, deps.baseUrl), new HttpJsonSmsAdapter(f), new BefianaSmsAdapter(f), new WhatsAppCloudAdapter(f)];
  if (deps.email) list.unshift(new EmailAdapter(deps.email, deps.baseUrl));
  return list;
}
