import { addAliasSchema } from "@mdp/shared";
import { json, parseBody, route } from "@mdp/db/http";
import { addUnitAlias, listUnitAliases } from "@mdp/ingestion";
import { begin, id, requireConnectorAdmin } from "../../../../_lib/guards";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { ctx } = await begin(req, db, requestId);
  return json({ items: await listUnitAliases(db, ctx.actor.countryId, id(params.id)) });
});

/** Adds a name variant; 409 if another unit already uses it. */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const { user, ctx } = await begin(req, db, requestId);
  requireConnectorAdmin(user);
  const { alias } = await parseBody(req, addAliasSchema);
  return json(await addUnitAlias(db, ctx, id(params.id), alias), { status: 201 });
});
