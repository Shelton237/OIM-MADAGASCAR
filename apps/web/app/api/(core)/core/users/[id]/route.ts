import { updateUserInputSchema, uuidSchema } from "@mdp/shared";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";
import { getUser, updateUser } from "@mdp/db";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  return json(await getUser(db, contextFor(session, req, requestId), uuidSchema.parse(params.id)));
});

/** Updates profile fields and status ("disabled" deactivates the account; there is no DELETE). */
export const PATCH = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const patch = await parseBody(req, updateUserInputSchema);
  return json(await updateUser(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), patch));
});
