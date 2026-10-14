import { z } from "zod";
import { CONTACT_CHANNELS } from "@mdp/shared";
import { resendContactCode } from "@mdp/db";
import { contextFor, json, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Sends a new code (one per minute, five per hour). */
export const POST = route<{ channel: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  return json(await resendContactCode(db, contextFor(session, req, requestId), z.enum(CONTACT_CHANNELS).parse(params.channel)));
});
