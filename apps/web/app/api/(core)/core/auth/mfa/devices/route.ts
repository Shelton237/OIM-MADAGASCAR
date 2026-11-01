import { clearDeviceCookie, clientIp, json, requireSession, route } from "@mdp/db/http";
import { revokeTrustedDevices } from "@mdp/db";

export const dynamic = "force-dynamic";

/** Forgets every trusted device of the caller. */
export const DELETE = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const result = await revokeTrustedDevices(db, session, "all", { ip: clientIp(req), requestId });
  return json(result, { headers: { "set-cookie": clearDeviceCookie() } });
});
