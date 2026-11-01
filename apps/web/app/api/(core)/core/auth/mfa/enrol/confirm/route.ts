import { mfaConfirmInputSchema } from "@mdp/shared";
import { clientIp, json, parseBody, requireSession, route } from "@mdp/db/http";
import { confirmEnrolment } from "@mdp/db";

export const dynamic = "force-dynamic";

/** Activates the factor with a first valid code; returns the recovery codes, shown once. Other sessions are revoked. */
export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db, { allowMfaEnrolmentPending: true });
  const input = await parseBody(req, mfaConfirmInputSchema);
  return json(await confirmEnrolment(db, session, input, { ip: clientIp(req), requestId }));
});
