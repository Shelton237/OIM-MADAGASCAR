import { json, parseBody, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam, requireAdminAction } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getProjectAi, updateProjectAi } from "@mdp/integrations";
import { projectAiInputSchema } from "@mdp/shared";


type P = { projectId: string };

/** `{ projectId, enabled, context: { fr, en, mg, examples } | null }`: AI allowed for the project and drafting context (ADR-0030). */
export const GET = route<P>(async (args) => {
  const { user } = await authed(args);
  const id = idParam.parse(args.params.projectId);
  await requireProject(args.db, user, id, "project:read");
  return json(await getProjectAi(args.db, id));
});

/** Authorising AI for a project and its drafting context are administration settings (R-RP-5, "Autorise pour le projet"). */
export const PUT = route<P>(async (args) => {
  const { user, ctx } = await authed(args);
  requireAdminAction(user, "settings:manage");
  const id = idParam.parse(args.params.projectId);
  await requireProject(args.db, user, id, "project:read");
  const body = await parseBody(args.req, projectAiInputSchema);
  return json(await updateProjectAi(args.db, ctx, id, body));
});
