import { json, route } from "@mdp/db/http";
import { contractContext, filtersOf, surveyQuestions } from "@mdp/analytics";
import { needProject, parseRead } from "../../../../_lib/ctx";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const { user, q } = await parseRead(req, db);
  const projectId = needProject(q);
  const c = await contractContext(db, user, projectId, q);
  return json({ items: await surveyQuestions(c, projectId, decodeURIComponent(params.id), filtersOf(q)) });
});
