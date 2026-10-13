import { z } from "zod";
import { batchingRuleSchema, getBatchingStatus, updateBatchingRule } from "@mdp/db";
import { contextFor, json, parseBody, parseQuery, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

const querySchema = z.object({ projectId: z.uuid() });

/** Batching rule of the project and number of submissions in no batch (dataset:manage). */
export const GET = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const { projectId } = parseQuery(req, querySchema);
  return json(await getBatchingStatus(db, contextFor(session, req, requestId), projectId));
});

/** Replaces the batching rule of the project (workflow:configure). Missing fields take their default. */
export const PUT = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const { projectId } = parseQuery(req, querySchema);
  const input = await parseBody(req, batchingRuleSchema);
  return json(await updateBatchingRule(db, contextFor(session, req, requestId), projectId, input));
});
