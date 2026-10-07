import { createCommentInputSchema, listCommentsQuerySchema, uuidSchema } from "@mdp/shared";
import { createComment, listThreads } from "@mdp/db";
import { contextFor, json, parseBody, parseQuery, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const session = await requireSession(req, db);
  const q = parseQuery(req, listCommentsQuerySchema);
  const items = await listThreads(db, session.user, uuidSchema.parse(params.id), {
    level: q.level,
    submissionId: q.submissionId,
    resolved: q.resolved === undefined ? undefined : q.resolved === "true",
  });
  return json({ items });
});

export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, createCommentInputSchema);
  return json(await createComment(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), input), { status: 201 });
});
