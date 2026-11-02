import { json, parseQuery, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { reportLocaleSchema } from "@mdp/shared";
import { z } from "zod";
import { authed, idParam } from "../_lib";

export const dynamic = "force-dynamic";
import { buildCatalog } from "@mdp/integrations";

/** Every field a template can use for this project, grouped, with a snippet to paste (Reports screen, "Champs disponibles"). */
export const GET = route(async (args) => {
  const { user } = await authed(args);
  const q = parseQuery(args.req, z.object({ projectId: idParam, locale: reportLocaleSchema.default("fr") }));
  await requireProject(args.db, user, q.projectId, "project:read");
  return json(await buildCatalog(args.db, q.projectId, q.locale));
});
