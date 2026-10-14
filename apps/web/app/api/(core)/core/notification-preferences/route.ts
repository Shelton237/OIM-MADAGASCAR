import { gatewayPreferencesInputSchema } from "@mdp/shared";
import { getGatewayPreferences, setNotificationPreferences } from "@mdp/db";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/**
 * Own preferences only (R-VW-6, ADR-0021): matrix event x channel (email, sms, whatsapp) with the digest choice.
 * Missing rows: e-mail on, SMS and WhatsApp off, immediate. The historical body `{ event, channel: "email", enabled }`
 * is still accepted.
 */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  return json({ items: await getGatewayPreferences(db, session.user.id) });
});

export const PUT = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, gatewayPreferencesInputSchema);
  return json({ items: await setNotificationPreferences(db, contextFor(session, req, requestId), input.preferences) });
});
