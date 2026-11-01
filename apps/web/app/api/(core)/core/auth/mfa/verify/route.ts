import { mfaVerifyInputSchema } from "@mdp/shared";
import { clientIp, deviceCookie, json, parseBody, requireSession, route, sessionCookie, readCookie, SESSION_COOKIE } from "@mdp/db/http";
import { verifySecondFactor } from "@mdp/db";

export const dynamic = "force-dynamic";

/**
 * Second step of the sign-in (ADR-0028): a TOTP code or a recovery code turns the pending session into a full one.
 * Body `{ code }` or `{ recoveryCode }`, plus `rememberDevice` to receive the trusted-device cookie.
 */
export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db, { allowMfaPending: true, allowPasswordChangePending: true, allowMfaEnrolmentPending: true });
  const input = await parseBody(req, mfaVerifyInputSchema);
  const result = await verifySecondFactor(db, session, input, { ip: clientIp(req), userAgent: req.headers.get("user-agent"), requestId });
  const headers = new Headers();
  // Same opaque token, new expiry: the cookie is re-issued so the browser keeps it as long as the server does.
  headers.append("set-cookie", sessionCookie(readCookie(req, SESSION_COOKIE) as string, result.expiresAt));
  if (result.trustedDevice) headers.append("set-cookie", deviceCookie(result.trustedDevice.token, result.trustedDevice.expiresAt));
  return json(
    {
      ok: true,
      expiresAt: result.expiresAt,
      usedRecoveryCode: result.usedRecoveryCode,
      recoveryCodesRemaining: result.recoveryCodesRemaining,
      mustChangePassword: session.user.mustChangePassword,
    },
    { headers },
  );
});
