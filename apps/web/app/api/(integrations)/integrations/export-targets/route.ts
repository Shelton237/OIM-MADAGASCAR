import { json, parseBody, route } from "@mdp/db/http";
import { authed, requireAdminAction } from "../_lib";

export const dynamic = "force-dynamic";
import { createTarget, listTargets } from "@mdp/integrations";
import { accessibleProjectIds, createExportTargetSchema, isAdministrator } from "@mdp/shared";


/** Targets the caller may use: all for administrators, otherwise those usable on projects where export:run is held. */

export const GET = route(async (args) => {
  const { user } = await authed(args);
  const all = await listTargets(args.db, user.countryId);
  if (isAdministrator(user)) return json({ items: all });
  const ids = accessibleProjectIds(user, "export:run");
  const visible = all.filter((t) => ids !== "all" && (t.projectId === null ? ids.length > 0 : ids.includes(t.projectId)));
  if (visible.length === 0 && ids !== "all" && ids.length === 0) return json({ items: [] });
  return json({ items: visible });
});

export const POST = route(async (args) => {
  const { user, ctx } = await authed(args);
  requireAdminAction(user, "connector:manage");
  return json(await createTarget(args.db, ctx, await parseBody(args.req, createExportTargetSchema)), { status: 201 });
});
