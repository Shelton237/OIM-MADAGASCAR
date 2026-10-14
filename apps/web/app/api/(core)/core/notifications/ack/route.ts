import { ackInputSchema } from "@mdp/shared";
import { acknowledgeWithToken, peekAckToken } from "@mdp/db";
import { contextFor, json, parseBody, parseQuery, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/**
 * Acknowledgement links (/a/<token>, ADR-0021). GET only reads what the link points to (mail scanners open links);
 * POST acknowledges after the logged-in user confirmed. The token is bound to its user, single-use, valid 72 hours.
 */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  const { token } = parseQuery(req, ackInputSchema.pick({ token: true }));
  return json(await peekAckToken(db, session.user, token));
});

export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, ackInputSchema);
  return json(await acknowledgeWithToken(db, contextFor(session, req, requestId), input.token, input.note));
});
