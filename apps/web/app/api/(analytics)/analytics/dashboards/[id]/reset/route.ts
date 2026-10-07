import { contextFor, json, requireSession, route } from "@mdp/db/http";
import { resetDashboard } from "@mdp/analytics";

export const dynamic = "force-dynamic";

/** Restores the factory composition of the project's default dashboard (R-DB-7). */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  return json(await resetDashboard(db, contextFor(session, req, requestId), params.id));
});
