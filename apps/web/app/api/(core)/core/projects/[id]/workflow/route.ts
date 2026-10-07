import { uuidSchema, workflowConfigSchema } from "@mdp/shared";
import { getWorkflowConfig, updateWorkflowConfig } from "@mdp/db";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  return json(await getWorkflowConfig(db, contextFor(session, req, requestId), uuidSchema.parse(params.id)));
});

/** Replaces the project transitions and exportable states (workflow:configure). */
export const PUT = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, workflowConfigSchema);
  return json(await updateWorkflowConfig(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), input));
});
