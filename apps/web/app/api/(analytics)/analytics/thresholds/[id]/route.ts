import { updateThresholdSchema, uuidSchema } from "@mdp/shared";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";
import { deleteThreshold, requireThreshold, thresholdView, updateThreshold } from "@mdp/analytics";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const session = await requireSession(req, db);
  return json(thresholdView(await requireThreshold(db, session.user, uuidSchema.parse(params.id))));
});

/** Audited with previous and new value (R-AL-6). */
export const PATCH = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, updateThresholdSchema);
  return json(await updateThreshold(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), input));
});

export const DELETE = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  await deleteThreshold(db, contextFor(session, req, requestId), uuidSchema.parse(params.id));
  return json({ ok: true });
});
