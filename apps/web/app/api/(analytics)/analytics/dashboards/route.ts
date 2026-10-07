import { createDashboardSchema } from "@mdp/shared";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";
import { createDashboard, listDashboards } from "@mdp/analytics";
import { needProject, parseRead } from "../../_lib/ctx";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db }) => {
  const { user, q } = await parseRead(req, db);
  return json({ items: await listDashboards(db, user, needProject(q)) });
});

export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, createDashboardSchema);
  return json(await createDashboard(db, contextFor(session, req, requestId), input), { status: 201 });
});
