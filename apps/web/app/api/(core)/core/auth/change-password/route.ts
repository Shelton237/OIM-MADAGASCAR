import { changePasswordInputSchema } from "@mdp/shared";
import { clientIp, json, parseBody, requireSession, route } from "@mdp/db/http";
import { changeOwnPassword } from "@mdp/db";

export const dynamic = "force-dynamic";

export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db, { allowPasswordChangePending: true, allowMfaEnrolmentPending: true });
  const input = await parseBody(req, changePasswordInputSchema);
  await changeOwnPassword(db, session, input, { ip: clientIp(req), requestId });
  return json({ ok: true });
});
