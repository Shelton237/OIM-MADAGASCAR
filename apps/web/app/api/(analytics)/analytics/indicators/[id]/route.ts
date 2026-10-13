import { updateIndicatorSchema, uuidSchema } from "@mdp/shared";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";
import { contractIndicator, indicatorView, localeOf, requireIndicator, updateIndicator } from "@mdp/analytics";
import { withUiLocale } from "../../../_lib/ctx";

export const dynamic = "force-dynamic";

export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const session = await requireSession(req, db);
  const rec = await requireIndicator(db, session.user, uuidSchema.parse(params.id));
  return json(contractIndicator(indicatorView(rec), localeOf(withUiLocale(req, {}), session.user)));
});

export const PATCH = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, updateIndicatorSchema);
  const next = await updateIndicator(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), input);
  return json(contractIndicator(next, localeOf(withUiLocale(req, {}), session.user)));
});

/** Archives the indicator (aggregates are kept, thresholds and dashboards stop reading it). */
export const DELETE = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const next = await updateIndicator(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), { status: "archived" });
  return json(contractIndicator(next, localeOf(withUiLocale(req, {}), session.user)));
});
