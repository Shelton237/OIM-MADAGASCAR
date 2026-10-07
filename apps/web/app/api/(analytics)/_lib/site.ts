import { uuidSchema } from "@mdp/shared";
import type { Db } from "@mdp/db";
import { filtersOf, localeOf, projectForSite, type ContractContext } from "@mdp/analytics";
import { parseRead } from "./ctx";

/** Session + site id + project (given, or the readable project that configures the site pages) + filters. */
export async function parseSite(req: Request, db: Db, rawSiteId: string) {
  const { user, q } = await parseRead(req, db);
  const siteId = uuidSchema.parse(rawSiteId);
  const project = await projectForSite(db, user, q.projectId, siteId);
  const c: ContractContext = { db, user, countryId: project.countryId, locale: localeOf(q, user) };
  return { c, q, siteId, projectId: project.id, f: filtersOf(q) };
}
