import { deliveryLogQuerySchema } from "@mdp/shared";
import { listDeliveries } from "@mdp/db";
import { json, parseQuery, requirePermission, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Delivery log of the country: metadata only (no message body, no address, no phone number). */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  requirePermission(session.user, "settings:manage");
  return json(await listDeliveries(db, session.user.countryId, parseQuery(req, deliveryLogQuerySchema)));
});
