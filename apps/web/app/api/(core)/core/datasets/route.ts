import { createDatasetInputSchema, listDatasetsQuerySchema } from "@mdp/shared";
import { createDataset, listDatasets } from "@mdp/db";
import { contextFor, json, parseBody, parseQuery, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Datasets the caller may see (state visibility per role, SRS 6.2). */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  return json(await listDatasets(db, session.user, parseQuery(req, listDatasetsQuerySchema)));
});

/** Creates a dataset (dataset:manage). */
export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, createDatasetInputSchema);
  return json(await createDataset(db, contextFor(session, req, requestId), input), { status: 201 });
});
