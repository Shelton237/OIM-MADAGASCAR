import { acknowledgeSchema, uuidSchema } from "@mdp/shared";
import { contextFor, json, parseOptionalBody, requireSession, route } from "@mdp/db/http";
import { acknowledgeAlert } from "@mdp/analytics";

export const dynamic = "force-dynamic";

/** Records actor and timestamp, writes the history and the audit log (R-AL-5). */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const { note } = await parseOptionalBody(req, acknowledgeSchema);
  return json(await acknowledgeAlert(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), note));
});
