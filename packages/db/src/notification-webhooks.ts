import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signatures of the notification gateway's HTTP exchanges (ADR-0021), server side only:
 *  - outgoing generic webhook: `X-MDP-Signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>.<body>")>`;
 *  - incoming WhatsApp Cloud API webhook: `X-Hub-Signature-256: sha256=<hex HMAC-SHA256(app secret, raw body)>`;
 *  - incoming Twilio status callback: `X-Twilio-Signature: base64(HMAC-SHA1(auth token, url + sorted key/value pairs))`.
 * Comparisons are constant-time.
 */

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

export function signWebhook(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

/** For receivers of the generic webhook (documented in docs/runbooks/configurer-notifications.md). */
export function verifyWebhookSignature(secret: string, timestamp: string, body: string, header: string | null, opts: { now?: Date; toleranceSeconds?: number } = {}): boolean {
  if (!header || !/^\d{9,12}$/.test(timestamp)) return false;
  const age = Math.abs((opts.now ?? new Date()).getTime() / 1000 - Number(timestamp));
  if (age > (opts.toleranceSeconds ?? 300)) return false;
  return safeEqual(signWebhook(secret, timestamp, body), header);
}

export function verifyMetaSignature(appSecret: string, rawBody: string, header: string | null): boolean {
  if (!header?.startsWith("sha256=")) return false;
  return safeEqual(`sha256=${createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex")}`, header);
}

export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, k) => acc + k + params[k], url);
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

export function verifyTwilioSignature(authToken: string, url: string, params: Record<string, string>, header: string | null): boolean {
  return Boolean(header) && safeEqual(twilioSignature(authToken, url, params), header as string);
}

export interface ProviderStatus {
  providerMessageId: string;
  status: string;
  errorCode: string | null;
  occurredAt: Date | null;
}

/** Statuses of a WhatsApp Cloud API webhook payload (entry[].changes[].value.statuses[]). Messages from users are ignored. */
export function parseMetaStatuses(body: unknown): ProviderStatus[] {
  const out: ProviderStatus[] = [];
  const entries = (body as { entry?: unknown[] } | null)?.entry;
  if (!Array.isArray(entries)) return out;
  for (const e of entries) {
    const changes = (e as { changes?: unknown[] }).changes;
    if (!Array.isArray(changes)) continue;
    for (const c of changes) {
      const statuses = (c as { value?: { statuses?: unknown[] } }).value?.statuses;
      if (!Array.isArray(statuses)) continue;
      for (const s of statuses) {
        const st = s as { id?: unknown; status?: unknown; timestamp?: unknown; errors?: { code?: unknown }[] };
        if (typeof st.id !== "string" || typeof st.status !== "string") continue;
        const ts = Number(st.timestamp);
        out.push({
          providerMessageId: st.id,
          status: st.status,
          errorCode: st.errors?.[0]?.code !== undefined ? String(st.errors[0].code) : null,
          occurredAt: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : null,
        });
      }
    }
  }
  return out;
}
