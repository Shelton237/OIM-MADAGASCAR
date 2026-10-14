import { listRecordsQuerySchema, uuidSchema } from "@mdp/shared";
import { listDatasetRecords } from "@mdp/db";
import { json, parseQuery, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/**
 * Usable records of the dataset: submission date, monitoring point, direction, origin, destination, quality flags and
 * comment counters; `anomalies=true` keeps the records with at least one quality flag. No respondent identity (R-NF-13).
 */
export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const session = await requireSession(req, db);
  return json(await listDatasetRecords(db, session.user, uuidSchema.parse(params.id), parseQuery(req, listRecordsQuerySchema)));
});
