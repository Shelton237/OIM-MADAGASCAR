import { regionalDecisionInputSchema, uuidSchema } from "@mdp/shared";
import { recordRegionalDecision } from "@mdp/db";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/**
 * Records the decision taken by the regional team outside the platform (ADR-0025, `regional.mode = "external"`):
 * validated or rejected, with the external reference, the decision date and a reason. Role, mode, state and version are
 * checked server-side; the change is audited like a transition.
 */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, regionalDecisionInputSchema);
  return json(await recordRegionalDecision(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), input));
});
