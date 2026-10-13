import { contextFor, json, parseQuery, requireSession, route } from "@mdp/db/http";
import { contractQuerySchema, runRecords } from "@mdp/analytics";
import { withUiLocale } from "../../_lib/ctx";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const q = withUiLocale(req, parseQuery(req, contractQuerySchema));
  return json(await runRecords(db, contextFor(session, req, requestId), q));
});
