import { grantMembershipInputSchema, uuidSchema } from "@mdp/shared";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";
import { getUser, grantMembership } from "@mdp/db";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const user = await getUser(db, contextFor(session, req, requestId), uuidSchema.parse(params.id));
  return json({ items: user.memberships });
});

/** Grants a role on a project (or the platform-wide administrator role). Additive; never inherited across projects. */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, grantMembershipInputSchema);
  const created = await grantMembership(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), input);
  return json(created, { status: 201 });
});
