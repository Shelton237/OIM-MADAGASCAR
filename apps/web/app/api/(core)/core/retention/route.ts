import { retentionPolicyInputSchema } from "@mdp/shared";
import { listRetentionPolicies, putRetentionPolicy } from "@mdp/db";
import { contextFor, json, parseBody, requirePermission, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Retention of personal data per project (ADR-0022): every project of the country, defaults when none was saved. */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  return json(await listRetentionPolicies(db, session.user.countryId));
});

/** { projectId, supersededPayloadDays?, rawPayloadMonths? (null = keep), aiLogDays?, notificationDays? }. Audited. */
export const PUT = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  const input = await parseBody(req, retentionPolicyInputSchema);
  return json(await putRetentionPolicy(db, contextFor(session, req, requestId), input));
});
