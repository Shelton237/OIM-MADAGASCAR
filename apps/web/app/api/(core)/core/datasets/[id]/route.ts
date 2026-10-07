import { uuidSchema } from "@mdp/shared";
import { getDataset } from "@mdp/db";
import { contextFor, json, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  return json(await getDataset(db, contextFor(session, req, requestId), uuidSchema.parse(params.id)));
});
