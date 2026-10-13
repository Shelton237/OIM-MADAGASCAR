import { uuidSchema } from "@mdp/shared";
import { datasetHistory } from "@mdp/db";
import { json, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Audit history of one dataset (R-AC-3): transitions with actor, time, states and reason; readable by anyone who can see the dataset. */
export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const session = await requireSession(req, db);
  return json({ items: await datasetHistory(db, session.user, uuidSchema.parse(params.id)) });
});
