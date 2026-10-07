import { json, requireSession, route } from "@mdp/db/http";
import { sessionUserView } from "@mdp/db";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db, { allowPasswordChangePending: true, allowMfaPending: true });
  return json({
    user: sessionUserView(session.user),
    mfaVerified: session.mfaVerified,
    expiresAt: session.expiresAt,
  });
});
