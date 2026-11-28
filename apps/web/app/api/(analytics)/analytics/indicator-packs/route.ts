import { applyIndicatorPackSchema } from "@mdp/shared";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";
import { applyIndicatorPack, listIndicatorPacks } from "@mdp/analytics";
import { needProject, parseRead } from "../../_lib/ctx";

export const dynamic = "force-dynamic";

/** Packs available to the project and the forms recognised for each role (configuration: `project:update`). */
export const GET = route(async ({ req, db }) => {
  const { user, q } = await parseRead(req, db);
  return json({ items: await listIndicatorPacks(db, user, needProject(q)) });
});

/** Applies a pack: creates the indicators the project lacks and fills the missing page settings. Adds only. */
export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, applyIndicatorPackSchema);
  return json(await applyIndicatorPack(db, contextFor(session, req, requestId), input));
});
