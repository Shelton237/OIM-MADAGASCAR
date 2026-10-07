import { resolveQuarantineBulkSchema } from "@mdp/shared";
import { json, parseBody, route } from "@mdp/db/http";
import { resolveQuarantineBulk } from "@mdp/ingestion";
import { begin, quarantineGuard } from "../../../_lib/guards";

export const dynamic = "force-dynamic";

/** Maps several labels to the same unit in one transaction. */
export const POST = route(async ({ req, db, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  const { ids, ...input } = await parseBody(req, resolveQuarantineBulkSchema);
  return json(await resolveQuarantineBulk(db, ctx, ids, input, quarantineGuard(user)));
});
