import { alertsQuerySchema } from "@mdp/shared";
import { json, parseQuery, requireSession, route } from "@mdp/db/http";
import { listAlerts } from "@mdp/analytics";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  return json(await listAlerts(db, session.user, parseQuery(req, alertsQuerySchema)));
});
