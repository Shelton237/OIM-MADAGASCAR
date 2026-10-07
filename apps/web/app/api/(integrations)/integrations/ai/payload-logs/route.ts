import { json, parseQuery, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { z } from "zod";
import { authed, idParam, limitOf } from "../../_lib";

export const dynamic = "force-dynamic";
import { listPayloadLogs } from "@mdp/integrations";


export const GET = route(async (args) => {
  const { user } = await authed(args);
  const q = parseQuery(args.req, z.object({ projectId: idParam }));
  await requireProject(args.db, user, q.projectId, "report:draft");
  return json({ items: await listPayloadLogs(args.db, q.projectId, limitOf(args.req).limit) });
});
