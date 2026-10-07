import { json, route } from "@mdp/db/http";
import { contractContext, surveyForms } from "@mdp/analytics";
import { needProject, parseRead } from "../../_lib/ctx";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db }) => {
  const { user, q } = await parseRead(req, db);
  const projectId = needProject(q);
  return json({ items: await surveyForms(await contractContext(db, user, projectId, q), projectId) });
});
