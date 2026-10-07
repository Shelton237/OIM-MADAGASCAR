import { uuidSchema } from "@mdp/shared";
import { contextFor, json, requireSession, route } from "@mdp/db/http";
import { revokeMembership } from "@mdp/db";

export const dynamic = "force-dynamic";

export const DELETE = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  await revokeMembership(db, contextFor(session, req, requestId), uuidSchema.parse(params.id));
  return json({ ok: true });
});
