import { resolveQuarantineSchema } from "@mdp/shared";
import { json, parseBody, route } from "@mdp/db/http";
import { resolveQuarantine } from "@mdp/ingestion";
import { begin, id, quarantineGuard } from "../../../../_lib/guards";

export const dynamic = "force-dynamic";

/** Maps the label to a unit, optionally keeps it as a name variant, and re-integrates the held submissions. */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  const body = await parseBody(req, resolveQuarantineSchema);
  return json(await resolveQuarantine(db, ctx, id(params.id), body, quarantineGuard(user)));
});
