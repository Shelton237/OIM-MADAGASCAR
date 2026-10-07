import { resolveCommentInputSchema, uuidSchema } from "@mdp/shared";
import { setThreadResolved } from "@mdp/db";
import { contextFor, json, parseOptionalBody, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Resolves (default) or reopens a thread: body { resolved: boolean }. */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseOptionalBody(req, resolveCommentInputSchema);
  return json(await setThreadResolved(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), input.resolved));
});
