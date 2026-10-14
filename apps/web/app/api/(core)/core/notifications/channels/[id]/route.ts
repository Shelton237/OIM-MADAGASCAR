import { channelPatchSchema, uuidSchema } from "@mdp/shared";
import { deleteChannel, updateChannel } from "@mdp/db";
import { contextFor, json, parseBody, requirePermission, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Omitted secrets are kept; null removes one. A new endpoint origin requires entering the secrets again. */
export const PATCH = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  const patch = await parseBody(req, channelPatchSchema);
  return json(await updateChannel(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), patch));
});

export const DELETE = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  await deleteChannel(db, contextFor(session, req, requestId), uuidSchema.parse(params.id));
  return json({ ok: true });
});
