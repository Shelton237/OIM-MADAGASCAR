import { z } from "zod";
import { CONTACT_CHANNELS } from "@mdp/shared";
import { revokeContact } from "@mdp/db";
import { contextFor, json, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Withdraws consent: the number is erased, the consent and withdrawal dates are kept. */
export const POST = route<{ channel: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  return json(await revokeContact(db, contextFor(session, req, requestId), z.enum(CONTACT_CHANNELS).parse(params.channel)));
});
