import { can, listSubmissionsQuerySchema } from "@mdp/shared";
import { ServiceError } from "@mdp/db";
import { json, parseQuery, route } from "@mdp/db/http";
import { listSubmissions } from "@mdp/ingestion";
import { begin, projectRef } from "../../_lib/guards";

export const dynamic = "force-dynamic";

/**
 * Submissions received for a project (Data screen): reception metadata and quality flags; the only answer returned is
 * the unresolved place label, for the roles that resolve places. Needs
 * `data:read` on the project; a project the caller cannot read answers 404, like an unknown one.
 */
export const GET = route(async ({ req, db, requestId }) => {
  const { user } = await begin(req, db, requestId);
  const q = parseQuery(req, listSubmissionsQuerySchema);
  const project = await projectRef(db, q.projectId);
  // `can()` carries the country rule of each role (a headquarters reviewer reads projects of another country).
  if (!can(user, "data:read", project)) throw new ServiceError("not_found", "Project not found");
  // The unresolved place label is free text of the enumerator: only the roles that resolve places read it, as in the quarantine.
  const placeLabels = can(user, "form:map", project) || can(user, "connector:manage", project);
  return json(await listSubmissions(db, project.countryId, q, { placeLabels }));
});
