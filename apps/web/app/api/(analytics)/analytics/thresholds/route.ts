import { createThresholdSchema } from "@mdp/shared";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";
import { createThreshold, listThresholds } from "@mdp/analytics";
import { needProject, parseRead } from "../../_lib/ctx";

export const dynamic = "force-dynamic";

export const GET = route(async ({ req, db }) => {
  const { user, q } = await parseRead(req, db);
  return json({ items: await listThresholds(db, user, needProject(q)) });
});

/** Needs threshold:manage; audited with actor and new value (R-AL-6). */
export const POST = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, createThresholdSchema);
  return json(await createThreshold(db, contextFor(session, req, requestId), input), { status: 201 });
});
