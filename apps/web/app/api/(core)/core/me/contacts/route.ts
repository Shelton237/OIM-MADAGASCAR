import { contactInputSchema } from "@mdp/shared";
import { listContacts, upsertContact } from "@mdp/db";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Own phone contacts (SMS, WhatsApp): hints only, never the number (R-NF-15). */
export const GET = route(async ({ req, db }) => {
  const session = await requireSession(req, db);
  return json({ items: await listContacts(db, session.user.id) });
});

/** Adds or replaces a number with explicit consent; a 6-digit code is sent to it (10 minutes, 5 attempts). */
export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, contactInputSchema);
  return json(await upsertContact(db, contextFor(session, req, requestId), input), { status: 201 });
});
