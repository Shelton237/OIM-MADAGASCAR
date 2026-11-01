import { clientIp, json, requireSession, route } from "@mdp/db/http";
import { beginEnrolment } from "@mdp/db";

export const dynamic = "force-dynamic";

/** Starts a TOTP enrolment: returns the secret and the otpauth URL once; nothing is active until `confirm`. */
export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db, { allowMfaEnrolmentPending: true });
  return json(await beginEnrolment(db, session, { ip: clientIp(req), requestId }));
});
