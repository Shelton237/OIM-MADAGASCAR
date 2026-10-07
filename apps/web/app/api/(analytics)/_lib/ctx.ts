import { ServiceError, type Db, type SessionUser } from "@mdp/db";
import { parseQuery, requireSession } from "@mdp/db/http";
import {
  contractContext,
  contractQuerySchema,
  filtersOf,
  indicatorFor,
  type ContractContext,
  type ContractQuery,
  type IndicatorRecord,
} from "@mdp/analytics";

/** Shared request plumbing of the analytics routes: session, query string, project, indicator, filters. */

export interface Parsed {
  user: SessionUser;
  q: ContractQuery;
}

export async function parseRead(req: Request, db: Db): Promise<Parsed> {
  const session = await requireSession(req, db);
  return { user: session.user, q: parseQuery(req, contractQuerySchema) };
}

export function needProject(q: ContractQuery): string {
  if (!q.projectId) throw new ServiceError("validation_failed", "projectId is required");
  return q.projectId;
}

export interface WithIndicator extends Parsed {
  c: ContractContext;
  ind: IndicatorRecord;
  f: ReturnType<typeof filtersOf>;
  projectId: string;
}

/** Session + `projectId` + `indicator` (id or code) + filters, with the project and indicator authorised for reading. */
export async function parseWithIndicator(req: Request, db: Db): Promise<WithIndicator> {
  const { user, q } = await parseRead(req, db);
  const projectId = needProject(q);
  const ref = q.indicatorId ?? q.indicator;
  if (!ref) throw new ServiceError("validation_failed", "indicator is required");
  const c = await contractContext(db, user, projectId, q);
  const { ind } = await indicatorFor(db, user, projectId, ref);
  return { user, q, c, ind, f: filtersOf(q), projectId };
}
