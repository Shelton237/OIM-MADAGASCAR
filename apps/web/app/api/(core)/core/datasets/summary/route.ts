import { datasetSummaryQuerySchema } from "@mdp/shared";
import { datasetSummary } from "@mdp/db";
import { json, parseQuery, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  const { projectId, from, to } = parseQuery(req, datasetSummaryQuerySchema);
  return json(await datasetSummary(db, session.user, projectId, { ...(from ? { from } : {}), ...(to ? { to } : {}) }));
});
