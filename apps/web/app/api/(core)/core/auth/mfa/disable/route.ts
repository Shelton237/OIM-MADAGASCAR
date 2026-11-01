import { mfaDisableInputSchema } from "@mdp/shared";
import { clearDeviceCookie, clientIp, json, parseBody, requireSession, route } from "@mdp/db/http";
import { disableMfa } from "@mdp/db";

export const dynamic = "force-dynamic";

/** Turns the factor off (password and current code required; refused when the role makes it mandatory). */
export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, mfaDisableInputSchema);
  await disableMfa(db, session, input, { ip: clientIp(req), requestId });
  return json({ ok: true }, { headers: { "set-cookie": clearDeviceCookie() } });
});
