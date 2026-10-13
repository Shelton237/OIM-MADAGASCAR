import { z } from "zod";
import { runBatchingNow } from "@mdp/db";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ projectId: z.uuid() });

/** "Regrouper maintenant": attaches every unbatched submission of the project now (dataset:manage). */
export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const { projectId } = await parseBody(req, bodySchema);
  return json(await runBatchingNow(db, contextFor(session, req, requestId), projectId));
});
