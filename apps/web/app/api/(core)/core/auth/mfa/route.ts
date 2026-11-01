import { DEVICE_COOKIE, json, readCookie, requireSession, route } from "@mdp/db/http";
import { getMfaStatus } from "@mdp/db";

export const dynamic = "force-dynamic";

/** Own second-factor status: enrolled method, recovery codes left, trusted devices, obligation by role. */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db, { allowMfaEnrolmentPending: true });
  return json(await getMfaStatus(db, session, { currentDeviceToken: readCookie(req, DEVICE_COOKIE) }));
});
