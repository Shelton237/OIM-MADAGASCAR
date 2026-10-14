import { enqueueChannelTest } from "@mdp/db";
import { contextFor, json, requirePermission, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Queues a test e-mail to the administrator's own address (SMTP is configured on the server: SMTP_*). */
export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  return json(await enqueueChannelTest(db, contextFor(session, req, requestId), { email: true }), { status: 202 });
});
