import { eraseSubmissionInputSchema, submissionRefSchema } from "@mdp/shared";
import { eraseSubmission, findSubmissions } from "@mdp/db";
import { contextFor, json, parseBody, parseQuery, requirePermission, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/**
 * Stored revisions of one KoBo submission (?koboUuid= or ?koboId=): metadata only, never the payload. Used to answer
 * an access or erasure request (docs/runbooks/suppression-et-droit-acces.md).
 */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  const ref = parseQuery(req, submissionRefSchema);
  return json({ items: await findSubmissions(db, session.user.countryId, ref) });
});

/** Erases the raw payload of every revision: { koboUuid | koboId, reason }. Irreversible, audited. */
export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  const input = await parseBody(req, eraseSubmissionInputSchema);
  return json(await eraseSubmission(db, contextFor(session, req, requestId), input));
});
