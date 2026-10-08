import { json, parseBody, parseQuery, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { z } from "zod";
import { authed, idParam } from "../_lib";

export const dynamic = "force-dynamic";
import { getAiSettings, setAiSettings } from "@mdp/integrations";

/** `{ allowed, enabled, provider, model }`: allowed = administrator allowed AI for the project and a provider exists; enabled = screen switch (off by default). */
export const GET = route(async (args) => {
  const { user } = await authed(args);
  const q = parseQuery(args.req, z.object({ projectId: idParam }));
  await requireProject(args.db, user, q.projectId, "project:read");
  return json(await getAiSettings(args.db, user.countryId, q.projectId));
});

export const PUT = route(async (args) => {
  const { user, ctx } = await authed(args);
  const body = await parseBody(args.req, z.object({ projectId: idParam, enabled: z.boolean() }));
  await requireProject(args.db, user, body.projectId, "report:draft");
  return json(await setAiSettings(args.db, ctx, body.projectId, body.enabled));
});
