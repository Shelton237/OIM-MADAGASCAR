import { contextFor, json, parseQuery, requireSession, route } from "@mdp/db/http";
import { contractQuerySchema, runRecords } from "@mdp/analytics";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const q = parseQuery(req, contractQuerySchema);
  return json(await runRecords(db, contextFor(session, req, requestId), q));
});
