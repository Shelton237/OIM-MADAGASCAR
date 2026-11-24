import { z } from "zod";
import { PROJECT_ROLES } from "./roles";

/**
 * Notification gateway (ADR-0021): one outbox, one dispatcher, several channels (e-mail, Microsoft Teams or a signed
 * webhook, SMS, WhatsApp). This module holds the vocabulary, the request schemas and the pure policies (quiet hours,
 * digest windows, fallback chain, phone numbers, SMS segments, body templates). No database, no network.
 *
 * Messages never carry respondent-level data: a short text and a deep link into the application.
 */

// ---------------------------------------------------------------- vocabulary

/** Every channel the dispatcher knows. Teams and webhook are broadcast destinations, not personal channels. */
export const GATEWAY_CHANNELS = ["email", "teams", "webhook", "sms", "whatsapp"] as const;
export type GatewayChannel = (typeof GATEWAY_CHANNELS)[number];

/** Channels a user can receive personally (preferences matrix). */
export const USER_CHANNELS = ["email", "sms", "whatsapp"] as const;
export type UserChannel = (typeof USER_CHANNELS)[number];

/** Channels that need a phone number in `user_contacts` (verified, with consent). */
export const CONTACT_CHANNELS = ["sms", "whatsapp"] as const;
export type ContactChannel = (typeof CONTACT_CHANNELS)[number];

/** Channels configured in the console (`notification_channels`). E-mail is configured by the server (SMTP_*). */
export const CONFIGURABLE_CHANNELS = ["teams", "webhook", "sms", "whatsapp"] as const;
export type ConfigurableChannel = (typeof CONFIGURABLE_CHANNELS)[number];

export const CHANNEL_PROVIDERS = {
  teams: ["teams_workflow"],
  webhook: ["webhook_hmac"],
  sms: ["twilio", "http_json", "befiana"],
  whatsapp: ["meta_cloud"],
} as const satisfies Record<ConfigurableChannel, readonly string[]>;
export type ChannelProvider = (typeof CHANNEL_PROVIDERS)[ConfigurableChannel][number] | "smtp";

export const NOTIFICATION_SOURCES = ["workflow", "alert", "ingestion", "report", "system"] as const;
export type NotificationSource = (typeof NOTIFICATION_SOURCES)[number];

export const NOTIFICATION_PRIORITIES = ["normal", "critical"] as const;
export type NotificationPriority = (typeof NOTIFICATION_PRIORITIES)[number];

/** Workflow events (R-VW-6), alert events (R-AL-4..8), ingestion failures (R-KB-6), report bulletins, system messages. */
export const GATEWAY_EVENTS = [
  "dataset_awaiting_review",
  "dataset_awaiting_regional_review",
  "comment_added",
  "dataset_validated",
  "dataset_rejected",
  "dataset_changed_after_validation",
  "alert_raised",
  "alert_repeated",
  "alert_escalated",
  "ingestion_failure",
  "report_ready",
  "contact_verification",
  "channel_cap_reached",
  "channel_test",
  /** An administrator reset the second factor of the recipient (ADR-0028); system message, e-mail only. */
  "mfa_reset",
] as const;
export type GatewayEvent = (typeof GATEWAY_EVENTS)[number];

/** Events a user can tune in the preferences matrix (system messages are always delivered). */
export const PREFERENCE_EVENTS = [
  "dataset_awaiting_review",
  "dataset_awaiting_regional_review",
  "comment_added",
  "dataset_validated",
  "dataset_rejected",
  "dataset_changed_after_validation",
  "alert_raised",
  "alert_repeated",
  "alert_escalated",
  "ingestion_failure",
  "report_ready",
] as const;
export type PreferenceEvent = (typeof PREFERENCE_EVENTS)[number];

/** Events that a Teams channel or a webhook can subscribe to. */
export const BROADCAST_EVENTS = PREFERENCE_EVENTS;

export const DIGEST_MODES = ["immediate", "hourly", "daily"] as const;
export type DigestMode = (typeof DIGEST_MODES)[number];

export const OUTBOX_STATUSES = ["pending", "sending", "sent", "failed", "cancelled"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

/** Fallback chain of critical messages to a user: a channel that fails or is unavailable hands over to the next one. */
export const FALLBACK_CHAIN: readonly UserChannel[] = ["whatsapp", "sms", "email"];

export function nextFallback(channel: GatewayChannel): UserChannel | null {
  const i = FALLBACK_CHAIN.indexOf(channel as UserChannel);
  return i < 0 || i === FALLBACK_CHAIN.length - 1 ? null : (FALLBACK_CHAIN[i + 1] as UserChannel);
}

/** Opt-out for e-mail (the historical behaviour, R-VW-6), opt-in for SMS and WhatsApp (cost and consent). */
export function defaultChannelEnabled(channel: UserChannel): boolean {
  return channel === "email";
}

/** Time zone of the platform's users (Madagascar). Quiet hours and digests use it unless configured otherwise. */
export const DEFAULT_NOTIFICATION_TZ = "Indian/Antananarivo";

// ---------------------------------------------------------------- recipients of thresholds

/** Historical shape `{ channel: "email", address }`, still accepted and stored unchanged. */
export const emailRecipientSchema = z.object({
  kind: z.literal("email").optional(),
  channel: z.literal("email").default("email"),
  address: z.string().trim().min(3).max(254),
});
export const userRecipientSchema = z.object({ kind: z.literal("user"), userId: z.uuid() });
/** Every member of the threshold's project holding this role. */
export const roleRecipientSchema = z.object({ kind: z.literal("role"), role: z.enum(PROJECT_ROLES) });
export const thresholdRecipientSchema = z.union([userRecipientSchema, roleRecipientSchema, emailRecipientSchema]);
export type ThresholdRecipient = z.infer<typeof thresholdRecipientSchema>;
export type EmailRecipient = z.infer<typeof emailRecipientSchema>;

export function isEmailRecipient(r: ThresholdRecipient): r is EmailRecipient {
  return r.kind === undefined || r.kind === "email";
}

/** Display label of a recipient (screens list them as text). */
export function recipientLabel(r: ThresholdRecipient, names: { users?: Record<string, string>; roles?: Record<string, string> } = {}): string {
  if (isEmailRecipient(r)) return r.address;
  if (r.kind === "user") return names.users?.[r.userId] ?? r.userId;
  return names.roles?.[r.role] ?? r.role;
}

// ---------------------------------------------------------------- payloads (no respondent data)

/** Alert payload: aggregates only (R-AL-7). */
export interface AlertNotificationPayload {
  thresholdName: string;
  indicatorName: { fr: string; en?: string | null };
  unit: { fr: string; en?: string | null } | null;
  targetName: string | null;
  targetLevel: string;
  ruleType: "absolute" | "relative";
  value: number | null;
  baseline: number | null;
  changePct: number | null;
  windowStart: string;
  windowEnd: string;
  severity: "warning" | "critical";
  /** Absolute or relative deep link to the alert. */
  link: string;
  /** Minutes without acknowledgement before the escalation, when the alert is escalated. */
  escalatedAfterMinutes?: number;
  projectName?: string;
}

export interface IngestionNotificationPayload {
  subject: string;
  text: string;
  formId: string | null;
  consecutiveFailures: number;
  link: string;
}

export interface SystemNotificationPayload {
  link: string;
  /** contact_verification: the one-time code, encrypted at rest (secret helpers of @mdp/db). */
  codeEncrypted?: string;
  channel?: GatewayChannel;
  provider?: string;
  capUnits?: number;
  usedUnits?: number;
}

// ---------------------------------------------------------------- quiet hours, digests

export const quietHoursSchema = z.object({
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  tz: z.string().min(1).max(64).default(DEFAULT_NOTIFICATION_TZ),
});
export type QuietHours = z.infer<typeof quietHoursSchema>;

/** Local wall-clock parts of an instant in a time zone (Intl only, no library). */
export function localParts(at: Date, tz: string): { year: number; month: number; day: number; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute") };
}

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Whether `at` falls in the quiet window, and when the window ends. The window may cross midnight (21:00-07:00).
 * start == end means no quiet window.
 */
export function quietWindow(at: Date, qh: QuietHours | null | undefined): { quiet: false } | { quiet: true; endsAt: Date } {
  if (!qh) return { quiet: false };
  const start = toMinutes(qh.start);
  const end = toMinutes(qh.end);
  if (start === end) return { quiet: false };
  const p = localParts(at, qh.tz);
  const now = p.hour * 60 + p.minute;
  const inside = start < end ? now >= start && now < end : now >= start || now < end;
  if (!inside) return { quiet: false };
  const wait = (end - now + 24 * 60) % (24 * 60) || 24 * 60;
  const endsAt = new Date(at.getTime() + wait * 60_000);
  endsAt.setUTCSeconds(0, 0);
  return { quiet: true, endsAt };
}

/** End of the digest window that contains `at`: the next full hour, or the next `dailyHour`:00 local time. */
export function digestWindowEnd(at: Date, mode: Exclude<DigestMode, "immediate">, tz: string = DEFAULT_NOTIFICATION_TZ, dailyHour = 7): Date {
  const p = localParts(at, tz);
  const minutesNow = p.hour * 60 + p.minute;
  const target = mode === "hourly" ? (p.hour + 1) * 60 : dailyHour * 60 + (minutesNow >= dailyHour * 60 ? 24 * 60 : 0);
  const end = new Date(at.getTime() + (target - minutesNow) * 60_000);
  end.setUTCSeconds(0, 0);
  return end;
}

/** Start of the calendar month of `at` in a time zone, as an instant (monthly caps). */
export function monthStart(at: Date, tz: string = DEFAULT_NOTIFICATION_TZ): Date {
  const p = localParts(at, tz);
  const elapsed = ((p.day - 1) * 24 * 60 + p.hour * 60 + p.minute) * 60_000;
  const start = new Date(at.getTime() - elapsed);
  start.setUTCSeconds(0, 0);
  return start;
}

// ---------------------------------------------------------------- phone numbers, SMS

/** E.164 (+ and 8 to 15 digits) from what a user types: spaces, dots, dashes, brackets and a 00 prefix are accepted. */
export function normalizePhone(input: string): string | null {
  let s = input.trim().replace(/[\s.\-()]/g, "");
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  return /^\+[1-9]\d{7,14}$/.test(s) ? s : null;
}

/** What screens show of a stored number: never the number itself. */
export function phoneHint(e164: string): string {
  return `•••• ${e164.slice(-2)}`;
}

const GSM7 = /^[\n\r !"#$%&'()*+,\-./0-9:;<=>?@A-Z_a-z£¥èéùìòÇØøÅåΔΦΓΛΩΠΨΣΘΞÆæßÉÄÖÑÜ§¿äöñüà^{}\\[~\]|€]*$/;

/** Number of SMS segments of a text (GSM-7: 160/153, otherwise UCS-2: 70/67). Used to estimate the cost. */
export function smsSegments(text: string): number {
  const gsm = GSM7.test(text);
  const single = gsm ? 160 : 70;
  const multi = gsm ? 153 : 67;
  const len = [...text].length;
  return len <= single ? 1 : Math.ceil(len / multi);
}

// ---------------------------------------------------------------- body templates (HTTP JSON SMS adapter)

/**
 * Replaces `{{name}}` placeholders. With `json`, values are escaped for a JSON string literal (the template keeps the
 * quotes: `"text": "{{text}}"`), so a message cannot break out of its field. Unknown placeholders become empty.
 */
export function fillTemplate(template: string, vars: Record<string, string>, opts: { json?: boolean } = {}): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => {
    const v = vars[k] ?? "";
    return opts.json ? JSON.stringify(v).slice(1, -1) : v;
  });
}

/** Value at a dotted path of a JSON response (`messages.0.id`). */
export function pickPath(obj: unknown, path: string | undefined | null): string | null {
  if (!path) return null;
  let cur: unknown = obj;
  for (const k of path.split(".")) {
    if (cur === null || typeof cur !== "object") return null;
    cur = (cur as Record<string, unknown>)[k];
  }
  return typeof cur === "string" || typeof cur === "number" ? String(cur) : null;
}

/** Variables a WhatsApp template parameter or an HTTP body may use. */
export const TEMPLATE_VARIABLES = ["title", "text", "link", "code", "project", "severity", "event", "name"] as const;
export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];

// ---------------------------------------------------------------- channel configuration (console)

const httpsUrl = z.url().refine((u) => /^https:\/\//i.test(u), { message: "https URL required" });
const events = z.array(z.enum(BROADCAST_EVENTS)).max(BROADCAST_EVENTS.length);

export const teamsSettingsSchema = z.object({
  events: events.default(["alert_raised", "alert_escalated", "ingestion_failure"]),
  projectIds: z.array(z.uuid()).max(100).default([]),
});
export const webhookSettingsSchema = teamsSettingsSchema.extend({ url: httpsUrl });
export const twilioSettingsSchema = z.object({
  baseUrl: httpsUrl.default("https://api.twilio.com"),
  accountSid: z.string().regex(/^[A-Za-z0-9]{8,64}$/),
  from: z.string().trim().max(32).optional(),
  messagingServiceSid: z.string().trim().max(64).optional(),
  /** Cost units counted per SMS segment (monthly cap). */
  unitCost: z.number().positive().max(1000).default(1),
  statusCallback: z.boolean().default(true),
});
export const httpJsonSettingsSchema = z.object({
  url: httpsUrl,
  method: z.enum(["POST", "PUT"]).default("POST"),
  /** Header values may use {{secret}}. */
  headers: z.record(z.string().regex(/^[A-Za-z0-9-]{1,64}$/), z.string().max(500)).default({}),
  /** JSON body with {{to}}, {{text}}, {{from}}, {{secret}} placeholders; must be valid JSON once filled. */
  bodyTemplate: z.string().min(2).max(4000),
  from: z.string().trim().max(32).optional(),
  /** Dotted path of the provider's message id in the JSON response (e.g. "data.id"). */
  messageIdPath: z.string().max(200).optional(),
  unitCost: z.number().positive().max(1000).default(1),
});
/** BEFIANA (Madagascar), API key of the "smsko" v1 API: the key is the only secret, the sender name is the account's. */
export const befianaSettingsSchema = z.object({
  baseUrl: httpsUrl.default("https://api.befiana.cloud"),
  /** Cost units counted per SMS segment (monthly cap). */
  unitCost: z.number().positive().max(1000).default(1),
});

/**
 * National number expected by BEFIANA: nine digits starting with 3, without the country code or the leading zero
 * ("+261 32 12 345 67" and "032 12 345 67" both give "321234567"). Null for any other number: BEFIANA only routes
 * to Madagascar, and a foreign number must fail clearly instead of reaching someone else's phone.
 */
export function befianaLocalNumber(phone: string | null | undefined): string | null {
  const raw = (phone ?? "").trim();
  const digits = raw.replace(/\D/g, "");
  let national: string;
  if (digits.startsWith("261")) national = digits.slice(3);
  else if (raw.startsWith("+") || raw.startsWith("00")) return null;
  else national = digits;
  national = national.replace(/^0+/, "");
  return /^3\d{8}$/.test(national) ? national : null;
}

export const whatsappTemplateSchema = z.object({
  name: z.string().regex(/^[a-z0-9_]{1,512}$/),
  /** Language code of the approved template ("fr", "en_US"); "auto" follows the user's language. */
  language: z.string().regex(/^(auto|[a-z]{2,3}(_[A-Z]{2})?)$/).default("auto"),
  /** Body parameters, in order, taken from the message variables. */
  params: z.array(z.enum(TEMPLATE_VARIABLES)).max(10).default([]),
  /** Authentication templates with a "copy code" button: the code is also passed to the button. */
  codeButton: z.boolean().default(false),
});
export type WhatsappTemplate = z.infer<typeof whatsappTemplateSchema>;
export const whatsappSettingsSchema = z.object({
  apiVersion: z.string().regex(/^v\d{1,3}\.\d{1,2}$/).default("v21.0"),
  phoneNumberId: z.string().regex(/^\d{5,32}$/),
  /** Template per event: business-initiated messages must use an approved template. */
  templates: z.partialRecord(z.enum(GATEWAY_EVENTS), whatsappTemplateSchema).default({}),
  unitCost: z.number().positive().max(1000).default(1),
});

/** Secret names per provider: write-only, encrypted at rest, never returned (only a hint). */
export const PROVIDER_SECRETS = {
  teams_workflow: ["url"],
  webhook_hmac: ["signingSecret"],
  twilio: ["authToken"],
  http_json: ["secret"],
  befiana: ["apiKey"],
  meta_cloud: ["accessToken", "appSecret", "verifyToken"],
} as const;
export type ConfigurableProvider = keyof typeof PROVIDER_SECRETS;

export const PROVIDER_SETTINGS = {
  teams_workflow: teamsSettingsSchema,
  webhook_hmac: webhookSettingsSchema,
  twilio: twilioSettingsSchema,
  http_json: httpJsonSettingsSchema,
  befiana: befianaSettingsSchema,
  meta_cloud: whatsappSettingsSchema,
} as const;

export function providerChannel(provider: ConfigurableProvider): ConfigurableChannel {
  return (Object.keys(CHANNEL_PROVIDERS) as ConfigurableChannel[]).find((c) => (CHANNEL_PROVIDERS[c] as readonly string[]).includes(provider)) as ConfigurableChannel;
}

const secretValue = z.string().min(1).max(4000).nullable();

export const channelInputSchema = z.object({
  provider: z.enum(["teams_workflow", "webhook_hmac", "twilio", "http_json", "befiana", "meta_cloud"]),
  name: z.string().trim().min(1).max(100),
  enabled: z.boolean().default(false),
  settings: z.record(z.string(), z.unknown()).default({}),
  /** Omitted key: keep the stored value; null: remove it. Changing the URL or host requires re-entering the secrets. */
  secrets: z.record(z.string(), secretValue).default({}),
  monthlyCapUnits: z.number().nonnegative().max(1_000_000).nullable().default(null),
  quietHours: quietHoursSchema.nullable().default(null),
});
export type ChannelInput = z.infer<typeof channelInputSchema>;
export const channelPatchSchema = channelInputSchema.omit({ provider: true }).partial();
export type ChannelPatch = z.infer<typeof channelPatchSchema>;

export interface ChannelView {
  id: string;
  channel: ConfigurableChannel;
  provider: ConfigurableProvider;
  name: string;
  enabled: boolean;
  settings: Record<string, unknown>;
  /** Secret name -> hint (last characters) or "" when set without hint; absent when not set. */
  secrets: Record<string, string>;
  monthlyCapUnits: number | null;
  quietHours: QuietHours | null;
  usage: { monthStart: string; units: number; messages: number };
  updatedAt: string;
}

export const notificationSettingsSchema = z.object({
  /** Minutes before an unacknowledged critical alert is escalated to the project managers; null disables it. */
  escalationMinutes: z.number().int().min(5).max(7 * 24 * 60).nullable(),
  /** Local hour of the daily digest. */
  digestHour: z.number().int().min(0).max(23),
  timezone: z.string().min(1).max(64),
});
export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;
export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = { escalationMinutes: null, digestHour: 7, timezone: DEFAULT_NOTIFICATION_TZ };

// ---------------------------------------------------------------- user side

export const gatewayPreferencesInputSchema = z.object({
  preferences: z
    .array(
      z.object({
        event: z.enum(PREFERENCE_EVENTS),
        channel: z.enum(USER_CHANNELS).default("email"),
        enabled: z.boolean(),
        digest: z.enum(DIGEST_MODES).optional(),
      }),
    )
    .min(1)
    .max(PREFERENCE_EVENTS.length * USER_CHANNELS.length),
});

export const contactInputSchema = z.object({
  channel: z.enum(CONTACT_CHANNELS),
  phone: z.string().trim().min(6).max(32),
  /** Explicit consent of the user (checkbox): required. */
  consent: z.literal(true),
});
export const contactVerifyInputSchema = z.object({ code: z.string().regex(/^\d{6}$/) });
export const ackInputSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{32,64}$/), note: z.string().trim().max(500).optional() });

export interface ContactView {
  channel: ContactChannel;
  hint: string | null;
  verified: boolean;
  verifiedAt: string | null;
  consentAt: string | null;
  consentSource: string | null;
  revokedAt: string | null;
  /** A code was sent and is still valid. */
  pendingVerification: boolean;
}

export interface GatewayPreferenceView {
  event: PreferenceEvent;
  channel: UserChannel;
  enabled: boolean;
  digest: DigestMode;
}

export interface DeliveryLogEntry {
  id: number;
  createdAt: string;
  source: NotificationSource;
  event: GatewayEvent;
  channel: GatewayChannel;
  priority: NotificationPriority;
  status: OutboxStatus;
  attempts: number;
  /** User name or "external" / channel name; never a phone number. */
  recipient: string;
  sentAt: string | null;
  providerStatus: string | null;
  costUnits: number | null;
  error: string | null;
}

export const deliveryLogQuerySchema = z.object({
  status: z.enum(OUTBOX_STATUSES).optional(),
  channel: z.enum(GATEWAY_CHANNELS).optional(),
  source: z.enum(NOTIFICATION_SOURCES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
