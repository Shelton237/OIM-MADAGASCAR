import { notificationSettingsSchema } from "@mdp/shared";
import { getNotificationSettings, updateNotificationSettings } from "@mdp/db";
import { contextFor, json, parseBody, requirePermission, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Escalation delay of unacknowledged critical alerts, daily digest hour and time zone of the country. */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  return json({ ...(await getNotificationSettings(db, session.user.countryId)), smtpConfigured: Boolean(process.env.SMTP_HOST?.trim()) });
});

export const PUT = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  const input = await parseBody(req, notificationSettingsSchema);
  return json(await updateNotificationSettings(db, contextFor(session, req, requestId), input));
});
