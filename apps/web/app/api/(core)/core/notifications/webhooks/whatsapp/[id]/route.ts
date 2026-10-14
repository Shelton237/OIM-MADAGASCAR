import { timingSafeEqual } from "node:crypto";
import { getDb, loadChannelSecrets, parseMetaStatuses, recordProviderStatus, verifyMetaSignature } from "@mdp/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * WhatsApp Cloud API webhook of one channel (ADR-0021): no session. GET answers Meta's subscription check with the
 * verify token; POST must carry X-Hub-Signature-256 (HMAC-SHA256 of the raw body with the app secret). Only delivery
 * statuses are read; incoming user messages are ignored (no free-text parsing, acknowledgement goes through links).
 */

const MAX_BODY = 1_000_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (body: string, status: number) => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

async function channelOf(params: Promise<{ id: string }>) {
  const { id } = await params;
  if (!UUID.test(id)) return null;
  const config = await loadChannelSecrets(getDb(), id);
  return config && config.provider === "meta_cloud" ? config : null;
}

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const config = await channelOf(ctx.params);
  if (!config) return text("not found", 404);
  const q = new URL(req.url).searchParams;
  const token = q.get("hub.verify_token") ?? "";
  const challenge = q.get("hub.challenge") ?? "";
  if (q.get("hub.mode") !== "subscribe" || !config.secrets.verifyToken || !same(token, config.secrets.verifyToken)) return text("forbidden", 403);
  return text(challenge.slice(0, 200), 200);
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const config = await channelOf(ctx.params);
  if (!config) return text("not found", 404);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return text("too large", 413);
  const raw = await req.text();
  if (raw.length > MAX_BODY) return text("too large", 413);
  if (!config.secrets.appSecret || !verifyMetaSignature(config.secrets.appSecret, raw, req.headers.get("x-hub-signature-256"))) return text("invalid signature", 401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return text("bad request", 400);
  }
  const db = getDb();
  try {
    for (const s of parseMetaStatuses(body)) {
      await recordProviderStatus(db, { channel: "whatsapp", provider: "meta_cloud", providerMessageId: s.providerMessageId, status: s.status, errorCode: s.errorCode, occurredAt: s.occurredAt });
    }
  } catch (err) {
    // Meta retries on non-2xx: report a server error without any payload detail.
    console.error(JSON.stringify({ level: "error", msg: "whatsapp webhook failed", err: err instanceof Error ? err.message : "error" }));
    return text("error", 500);
  }
  return text("ok", 200);
}
