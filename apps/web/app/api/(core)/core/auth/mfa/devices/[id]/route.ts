import { uuidSchema } from "@mdp/shared";
import { clientIp, json, requireSession, route } from "@mdp/db/http";
import { revokeTrustedDevices } from "@mdp/db";

export const dynamic = "force-dynamic";

/** Forgets one trusted device of the caller. */
export const DELETE = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  return json(await revokeTrustedDevices(db, session, uuidSchema.parse(params.id), { ip: clientIp(req), requestId }));
});
