import { uuidSchema } from "@mdp/shared";
import { contextFor, json, requireSession, route } from "@mdp/db/http";
import { resetMfaByAdmin } from "@mdp/db";

export const dynamic = "force-dynamic";

/** Administrator: removes the user's second factor, recovery codes and trusted devices, revokes sessions, notifies. */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  return json(await resetMfaByAdmin(db, contextFor(session, req, requestId), uuidSchema.parse(params.id)));
});
