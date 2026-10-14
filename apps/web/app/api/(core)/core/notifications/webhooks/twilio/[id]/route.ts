import { getDb, loadChannelSecrets, recordProviderStatus, verifyTwilioSignature } from "@mdp/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Twilio status callback of one SMS channel (ADR-0021): no session, X-Twilio-Signature checked with the channel's auth
 * token against the public URL (APP_BASE_URL + path: the proxy in front may change the internal URL).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (body: string, status: number) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  if (!UUID.test(id)) return text("not found", 404);
  const db = getDb();
  const config = await loadChannelSecrets(db, id);
  if (!config || config.provider !== "twilio" || !config.secrets.authToken) return text("not found", 404);
  const raw = await req.text();
  if (raw.length > 100_000) return text("too large", 413);
  const params = Object.fromEntries(new URLSearchParams(raw));
  const base = (process.env.APP_BASE_URL ?? new URL(req.url).origin).replace(/\/$/, "");
  const url = `${base}/api/core/notifications/webhooks/twilio/${id}`;
  if (!verifyTwilioSignature(config.secrets.authToken, url, params, req.headers.get("x-twilio-signature"))) return text("invalid signature", 401);
  const sid = params.MessageSid ?? params.SmsSid;
  const status = params.MessageStatus ?? params.SmsStatus;
  if (sid && status) {
    await recordProviderStatus(db, { channel: "sms", provider: "twilio", providerMessageId: sid, status, errorCode: params.ErrorCode ?? null, occurredAt: null });
  }
  return text("ok", 200);
}
