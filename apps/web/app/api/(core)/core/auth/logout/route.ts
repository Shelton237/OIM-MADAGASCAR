import { clearSessionCookie, clientIp, json, requireSession, route } from "@mdp/db/http";
import { logout } from "@mdp/db";

export const dynamic = "force-dynamic";

export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db, { allowPasswordChangePending: true, allowMfaPending: true, allowMfaEnrolmentPending: true });
  await logout(db, session, { ip: clientIp(req), requestId });
  return json({ ok: true }, { headers: { "set-cookie": clearSessionCookie() } });
});
