import { dashboardDraftSchema } from "@mdp/shared";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";
import { deleteDashboard, getDashboard, replaceDashboard } from "@mdp/analytics";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const session = await requireSession(req, db);
  return json(await getDashboard(db, session.user, params.id));
});

export const PUT = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const draft = await parseBody(req, dashboardDraftSchema);
  return json(await replaceDashboard(db, contextFor(session, req, requestId), params.id, draft));
});

export const DELETE = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  await deleteDashboard(db, contextFor(session, req, requestId), params.id);
  return json({ ok: true });
});
