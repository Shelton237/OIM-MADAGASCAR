import { uuidSchema } from "@mdp/shared";
import { contextFor, json, requireSession, route } from "@mdp/db/http";
import { listProjectMembers } from "@mdp/db";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  return json({ items: await listProjectMembers(db, contextFor(session, req, requestId), uuidSchema.parse(params.id)) });
});
