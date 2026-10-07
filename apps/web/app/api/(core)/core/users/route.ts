import { createUserInputSchema, listUsersQuerySchema } from "@mdp/shared";
import { contextFor, json, parseBody, parseQuery, requireSession, route } from "@mdp/db/http";
import { createUser, listUsers } from "@mdp/db";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const query = parseQuery(req, listUsersQuerySchema);
  return json(await listUsers(db, contextFor(session, req, requestId), query));
});

export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, createUserInputSchema);
  const result = await createUser(db, contextFor(session, req, requestId), input);
  return json(result, { status: 201 });
});
