import { z } from "zod";
import { uuidSchema } from "@mdp/shared";
import { listDatasetRecords } from "@mdp/db";
import { json, parseQuery, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

const pageSchema = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0) });

/** Records of the dataset: submission date, monitoring point, direction, origin, destination and comment counters; no respondent identity (R-NF-13). */
export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const session = await requireSession(req, db);
  return json(await listDatasetRecords(db, session.user, uuidSchema.parse(params.id), parseQuery(req, pageSchema)));
});
