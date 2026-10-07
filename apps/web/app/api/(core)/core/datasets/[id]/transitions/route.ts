import { transitionInputSchema, uuidSchema } from "@mdp/shared";
import { transitionDataset } from "@mdp/db";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Moves the dataset along a configured transition; role, reason and version are checked server-side (R-VW-3). */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, transitionInputSchema);
  return json(await transitionDataset(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), input));
});
