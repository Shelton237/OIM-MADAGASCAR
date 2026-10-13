import { ServiceError, type Db, type SessionUser } from "@mdp/db";
import { parseQuery, readCookie, requireSession } from "@mdp/db/http";
import { LOCALE_COOKIE, isLocale } from "../../../../features/shell/lib/preferences";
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
  return { user: session.user, q: withUiLocale(req, parseQuery(req, contractQuerySchema)) };
}

/**
 * Labels (indicator names, units, answer choices) follow the language shown on screen: an explicit `locale`
 * parameter first, then the interface language cookie. Without this, the stored user preference was used and a
 * French screen could receive English labels (and the reverse).
 */
export function withUiLocale<T extends { locale?: ContractQuery["locale"] }>(req: Request, q: T): T {
  if (q.locale) return q;
  const cookie = readCookie(req, LOCALE_COOKIE);
  return isLocale(cookie) ? { ...q, locale: cookie } : q;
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
