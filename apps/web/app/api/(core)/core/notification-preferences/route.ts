import { notificationPreferencesInputSchema } from "@mdp/shared";
import { getNotificationPreferences, setNotificationPreferences } from "@mdp/db";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Own preferences only (R-VW-6). Missing rows mean enabled. */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  return json({ items: await getNotificationPreferences(db, session.user.id) });
});

export const PUT = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, notificationPreferencesInputSchema);
  return json({ items: await setNotificationPreferences(db, contextFor(session, req, requestId), input.preferences) });
});
