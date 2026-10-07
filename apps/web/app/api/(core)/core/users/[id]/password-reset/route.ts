import { resetPasswordInputSchema, uuidSchema } from "@mdp/shared";
import { contextFor, json, parseOptionalBody, requireSession, route } from "@mdp/db/http";
import { resetPassword } from "@mdp/db";

export const dynamic = "force-dynamic";

export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseOptionalBody(req, resetPasswordInputSchema);
  return json(await resetPassword(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), input));
});
