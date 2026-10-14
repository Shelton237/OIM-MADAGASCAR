import { uuidSchema } from "@mdp/shared";
import { enqueueChannelTest } from "@mdp/db";
import { contextFor, json, requirePermission, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Queues a test message: to the administrator's own verified number (SMS, WhatsApp) or to the Teams/webhook destination. */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  return json(await enqueueChannelTest(db, contextFor(session, req, requestId), { channelId: uuidSchema.parse(params.id) }), { status: 202 });
});
