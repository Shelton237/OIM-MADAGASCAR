import { sql } from "drizzle-orm";
import { requireProject } from "@mdp/db";
import { json, route } from "@mdp/db/http";
import { rows } from "@mdp/analytics";
import { needProject, parseRead } from "../../_lib/ctx";

export const dynamic = "force-dynamic";

/** Sub-title data of the screens: project, freshness of the aggregates and number of indicators. */
export const GET = route(async ({ req, db }) => {
  const { user, q } = await parseRead(req, db);
  const project = await requireProject(db, user, needProject(q), "data:read");
  const [r] = await rows<{ as_of: Date | null; changed: Date | null; n: number }>(
    db,
    sql`SELECT (SELECT max(computed_at) FROM indicator_runs WHERE project_id = ${project.id}::uuid) AS as_of,
               (SELECT max(changed_at) FROM indicator_runs WHERE project_id = ${project.id}::uuid) AS changed,
               (SELECT count(*)::int FROM indicators WHERE project_id = ${project.id}::uuid AND status = 'active') AS n`,
  );
  return json({ project: { id: project.id, name: project.name }, asOf: r?.as_of?.toISOString() ?? null, lastDataAt: r?.changed?.toISOString() ?? null, indicators: r?.n ?? 0 });
});
