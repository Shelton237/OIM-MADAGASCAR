import { saveProjectRoundInputSchema, uuidSchema } from "@mdp/shared";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";
import { listProjectRounds, saveProjectRound } from "@mdp/db";

export const dynamic = "force-dynamic";

/** Rounds of a project (same list as GET /api/core/periods?projectId=). */
export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const session = await requireSession(req, db);
  return json({ items: await listProjectRounds(db, session.user, uuidSchema.parse(params.id)) });
});

/** Creates a round (no id: the application assigns it) or updates the round whose id is given. Rounds are not deleted. */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, saveProjectRoundInputSchema);
  const round = await saveProjectRound(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), input);
  return json(round, { status: input.id ? 200 : 201 });
});
