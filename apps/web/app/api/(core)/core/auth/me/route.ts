import { json, requireSession, route } from "@mdp/db/http";
import { sessionUserView } from "@mdp/db";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db, { allowPasswordChangePending: true, allowMfaPending: true, allowMfaEnrolmentPending: true });
  return json({
    user: sessionUserView(session.user),
    mfaVerified: session.mfaVerified,
    mfaObligation: session.mfaObligation,
    expiresAt: session.expiresAt,
  });
});
