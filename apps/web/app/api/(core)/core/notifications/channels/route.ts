import { channelInputSchema } from "@mdp/shared";
import { createChannel, listChannels } from "@mdp/db";
import { contextFor, json, parseBody, requirePermission, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Channels of the administrator's country (ADR-0021). Secrets are write-only: the response carries hints only. */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  return json({ items: await listChannels(db, session.user.countryId) });
});

export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  const input = await parseBody(req, channelInputSchema);
  return json(await createChannel(db, contextFor(session, req, requestId), input), { status: 201 });
});
