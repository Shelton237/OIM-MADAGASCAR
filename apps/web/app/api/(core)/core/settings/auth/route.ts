import { updateAuthPolicyInputSchema } from "@mdp/shared";
import { getAuthPolicy, updateAuthPolicy } from "@mdp/db";
import { clientIp, json, parseBody, requirePermission, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Password, lockout and session policy of the administrator's country (R-AC-4, R-AC-5). */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  return json(await getAuthPolicy(db, session.user.countryId));
});

export const PUT = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  const patch = await parseBody(req, updateAuthPolicyInputSchema);
  const actor = { id: session.user.id, email: session.user.email };
  const next = await updateAuthPolicy(db, session.user.countryId, patch, actor, { ip: clientIp(req), requestId });
  return json(next);
});
