import { updateDisclaimerInputSchema } from "@mdp/shared";
import { getDisclaimer, updateDisclaimer } from "@mdp/db";
import { clientIp, json, parseBody, requirePermission, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Provisional-data disclaimer (R-VW-1): readable by any signed-in user, defaults when unset. */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  return json({ text: await getDisclaimer(db, session.user.countryId) });
});

/** Administrator only (settings:manage). An empty text restores the default wording. */
export const PUT = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  const { text } = await parseBody(req, updateDisclaimerInputSchema);
  const actor = { id: session.user.id, email: session.user.email };
  return json({ text: await updateDisclaimer(db, session.user.countryId, text, actor, { ip: clientIp(req), requestId }) });
});
