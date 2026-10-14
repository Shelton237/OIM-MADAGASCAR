import { z } from "zod";
import { CONTACT_CHANNELS } from "@mdp/shared";
import { deleteContact } from "@mdp/db";
import { contextFor, json, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Deletes the contact entirely (number, consent dates); queued messages on the channel are cancelled. */
export const DELETE = route<{ channel: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  await deleteContact(db, contextFor(session, req, requestId), z.enum(CONTACT_CHANNELS).parse(params.channel));
  return json({ ok: true });
});
