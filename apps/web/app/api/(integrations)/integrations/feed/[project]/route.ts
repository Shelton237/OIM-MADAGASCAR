import { clientIp, route } from "@mdp/db/http";
import { serveFeed } from "@mdp/integrations";

export const dynamic = "force-dynamic";

/** OData service document of the validated data feed of a project (partner token, no session). */
export const GET = route<{ project: string }>(async ({ req, db, params }) => serveFeed(db, req, { project: params.project, ip: clientIp(req) }));
export const HEAD = GET;
