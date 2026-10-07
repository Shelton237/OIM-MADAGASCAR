import { ServiceError } from "@mdp/db";
import { json, route } from "@mdp/db/http";
import { filtersOf, localeOf, projectForSite, seriesBySite } from "@mdp/analytics";
import { parseRead } from "../../_lib/ctx";

export const dynamic = "force-dynamic";

/** Time series of indicators (by code) for a site, a unit or the whole project. */
export const GET = route(async ({ req, db }) => {
  const { user, q } = await parseRead(req, db);
  if (!q.indicators?.length) throw new ServiceError("validation_failed", "indicators is required");
  const project = await projectForSite(db, user, q.projectId, q.siteId);
  const c = { db, user, countryId: project.countryId, locale: localeOf(q, user) };
  return json(await seriesBySite(c, q.indicators, project.id, filtersOf(q)));
});
