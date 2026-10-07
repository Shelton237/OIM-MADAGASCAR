import { getDb } from "@mdp/db";
import { defaultSender, handleWebhook } from "@mdp/ingestion";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** KoBo REST Services receiver: no session, shared secret, acknowledges in under 2 s and queues the work. */
export const POST = (req: Request): Promise<Response> => handleWebhook(req, { db: getDb(), sender: defaultSender });

const notAllowed = () =>
  new Response(JSON.stringify({ error: { code: "method_not_allowed", message: "POST only" } }), { status: 405, headers: { allow: "POST", "content-type": "application/json" } });
export const GET = notAllowed;
export const PUT = notAllowed;
export const PATCH = notAllowed;
export const DELETE = notAllowed;
