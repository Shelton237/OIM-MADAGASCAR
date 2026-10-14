import { z } from "zod";
import { CONTACT_CHANNELS, contactVerifyInputSchema } from "@mdp/shared";
import { verifyContact } from "@mdp/db";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Checks the 6-digit code. Errors: invalid_code (with `remaining`), code_expired, too_many_attempts, code_required. */
export const POST = route<{ channel: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const { code } = await parseBody(req, contactVerifyInputSchema);
  return json(await verifyContact(db, contextFor(session, req, requestId), z.enum(CONTACT_CHANNELS).parse(params.channel), code));
});
