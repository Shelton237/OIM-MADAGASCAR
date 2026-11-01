import { mfaRecoveryCodesInputSchema } from "@mdp/shared";
import { clientIp, json, parseBody, requireSession, route } from "@mdp/db/http";
import { regenerateRecoveryCodes } from "@mdp/db";

export const dynamic = "force-dynamic";

/** New set of recovery codes (the previous ones stop working), shown once. */
export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, mfaRecoveryCodesInputSchema);
  return json(await regenerateRecoveryCodes(db, session, input, { ip: clientIp(req), requestId }));
});
