import { clientIp, route } from "@mdp/db/http";
import { serveFeed } from "@mdp/integrations";

export const dynamic = "force-dynamic";

/**
 * `$metadata` or one collection of the validated data feed (ADR-0029): read-only OData v4 subset and CSV, partner
 * token in `Authorization: Bearer` (or `?key=` when the token allows it). Only validated and published aggregates,
 * small cells hidden, never a submission.
 */
export const GET = route<{ project: string; collection: string }>(async ({ req, db, params }) =>
  serveFeed(db, req, { project: params.project, collection: params.collection, ip: clientIp(req) }),
);
export const HEAD = GET;
