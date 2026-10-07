import { correctionInputSchema, uuidSchema } from "@mdp/shared";
import { recordCorrection } from "@mdp/db";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Declares a correction of a record; on a validated or published dataset it returns to review (R-VW-5). */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, correctionInputSchema);
  return json(await recordCorrection(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), input));
});
