import { createIndicatorSchema } from "@mdp/shared";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";
import { contractIndicator, createIndicator, listIndicators, localeOf } from "@mdp/analytics";
import { needProject, parseRead } from "../../_lib/ctx";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db }) => {
  const { user, q } = await parseRead(req, db);
  const list = await listIndicators(db, user, needProject(q));
  const locale = localeOf(q, user);
  return json({ items: list.map((v) => contractIndicator(v, locale)) });
});

/** Indicator definitions are configuration (project:update). */
export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, createIndicatorSchema);
  const created = await createIndicator(db, contextFor(session, req, requestId), input);
  return json(contractIndicator(created, localeOf({}, session.user)), { status: 201 });
});
