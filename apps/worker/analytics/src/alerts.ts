import { sql, type SQL } from "drizzle-orm";
import { auditActor, recordAudit, requireProject, ServiceError, type Db, type Executor, type RequestContext, type SessionUser } from "@mdp/db";
import type { AlertEventType, AlertEventView, AlertStatus, AlertView, AlertsQuery, Severity, UnitLevel } from "@mdp/shared";
import { PRODUCTION_SOURCE, rows, type SourceRelations } from "./source";

/** Alerts: listing, history, acknowledgement (R-AL-4, R-AL-5). Creation and resolution belong to evaluate.ts. */

interface AlertRecord {
  id: string;
  country_id: string;
  project_id: string;
  threshold_id: string;
  threshold_name: string;
  indicator_id: string;
  indicator_code: string;
  severity: Severity;
  status: AlertStatus;
  unit_level: UnitLevel;
  unit_id: string | null;
  site_id: string | null;
  target_name: string | null;
  rule_type: "absolute" | "relative";
  value: string | null;
  baseline: string | null;
  change_pct: string | null;
  window_start: string;
  window_end: string;
  raised_at: Date;
  last_evaluated_at: Date;
  last_notified_at: Date | null;
  acknowledged_at: Date | null;
  acknowledged_by: string | null;
  ack_name: string | null;
  ack_email: string | null;
  acknowledge_note: string | null;
  resolved_at: Date | null;
}

const SELECT = sql`
  SELECT a.id, a.country_id, a.project_id, a.threshold_id, t.name AS threshold_name, a.indicator_id, i.code AS indicator_code, a.severity, a.status,
         a.unit_level, a.unit_id, a.site_id, a.target_name, a.rule_type, a.value::text, a.baseline::text, a.change_pct::text,
         a.window_start::text, a.window_end::text, a.raised_at, a.last_evaluated_at, a.last_notified_at, a.acknowledged_at,
         a.acknowledged_by, u.name AS ack_name, u.email AS ack_email, a.acknowledge_note, a.resolved_at
  FROM alerts a
  JOIN thresholds t ON t.id = a.threshold_id
  JOIN indicators i ON i.id = a.indicator_id
  LEFT JOIN users u ON u.id = a.acknowledged_by`;

const num = (v: string | null) => (v === null ? null : Number(v));
const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function alertView(r: AlertRecord): AlertView {
  return {
    id: r.id,
    projectId: r.project_id,
    thresholdId: r.threshold_id,
    thresholdName: r.threshold_name,
    indicatorId: r.indicator_id,
    indicatorCode: r.indicator_code,
    severity: r.severity,
    status: r.status,
    unitLevel: r.unit_level,
    unitId: r.unit_id,
    siteId: r.site_id,
    targetName: r.target_name,
    value: num(r.value),
    baseline: num(r.baseline),
    changePct: num(r.change_pct),
    ruleType: r.rule_type,
    windowStart: r.window_start,
    windowEnd: r.window_end,
    raisedAt: r.raised_at.toISOString(),
    lastEvaluatedAt: r.last_evaluated_at.toISOString(),
    lastNotifiedAt: iso(r.last_notified_at),
    acknowledgedAt: iso(r.acknowledged_at),
    acknowledgedBy: r.acknowledged_by ? { id: r.acknowledged_by, name: r.ack_name, email: r.ack_email } : null,
    acknowledgeNote: r.acknowledge_note,
    resolvedAt: iso(r.resolved_at),
  };
}

async function findAlert(db: Executor, id: string): Promise<AlertRecord | null> {
  const [r] = await rows<AlertRecord>(db, sql`${SELECT} WHERE a.id = ${id}::uuid`);
  return r ?? null;
}

export interface AlertList {
  items: AlertView[];
  total: number;
  /** Counters for the dashboard KPI "open alerts" (01-dashboard.md). */
  counts: { open: number; acknowledged: number; critical: number };
}

export async function listAlerts(db: Executor, user: SessionUser, q: AlertsQuery): Promise<AlertList> {
  await requireProject(db, user, q.projectId, "data:read");
  const where: SQL[] = [sql`a.project_id = ${q.projectId}::uuid`];
  if (q.status === "active") where.push(sql`a.status IN ('open', 'acknowledged')`);
  else if (q.status !== "all") where.push(sql`a.status = ${q.status}`);
  if (q.severity) where.push(sql`a.severity = ${q.severity}`);
  if (q.indicatorId) where.push(sql`a.indicator_id = ${q.indicatorId}::uuid`);
  if (q.thresholdId) where.push(sql`a.threshold_id = ${q.thresholdId}::uuid`);
  if (q.unitId) where.push(sql`a.unit_id = ${q.unitId}::uuid`);
  if (q.siteId) where.push(sql`a.site_id = ${q.siteId}::uuid`);
  if (q.from) where.push(sql`a.raised_at >= ${q.from}::date`);
  if (q.to) where.push(sql`a.raised_at < (${q.to}::date + 1)`);
  const w = sql.join(where, sql` AND `);
  const list = await rows<AlertRecord>(db, sql`${SELECT} WHERE ${w} ORDER BY a.raised_at DESC, a.id LIMIT ${q.limit} OFFSET ${q.offset}`);
  const [tot] = await rows<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM alerts a WHERE ${w}`);
  const [c] = await rows<{ open: number; ack: number; crit: number }>(
    db,
    sql`SELECT count(*) FILTER (WHERE status = 'open')::int AS open, count(*) FILTER (WHERE status = 'acknowledged')::int AS ack,
               count(*) FILTER (WHERE status IN ('open', 'acknowledged') AND severity = 'critical')::int AS crit
        FROM alerts WHERE project_id = ${q.projectId}::uuid`,
  );
  return { items: list.map(alertView), total: tot?.n ?? 0, counts: { open: c?.open ?? 0, acknowledged: c?.ack ?? 0, critical: c?.crit ?? 0 } };
}

export async function getAlert(db: Executor, user: SessionUser, id: string): Promise<{ alert: AlertView; events: AlertEventView[] }> {
  const rec = await findAlert(db, id);
  if (!rec) throw new ServiceError("not_found", "Alert not found");
  await requireProject(db, user, rec.project_id, "data:read");
  const ev = await rows<{ id: string; type: AlertEventType; at: Date; actor_id: string | null; name: string | null; email: string | null; data: Record<string, unknown> }>(
    db,
    sql`SELECT e.id, e.type, e.at, e.actor_id, u.name, u.email, e.data FROM alert_events e LEFT JOIN users u ON u.id = e.actor_id
        WHERE e.alert_id = ${id}::uuid ORDER BY e.id`,
  );
  return {
    alert: alertView(rec),
    events: ev.map((e) => ({ id: Number(e.id), type: e.type, at: e.at.toISOString(), actor: e.actor_id ? { id: e.actor_id, name: e.name, email: e.email } : null, data: e.data })),
  };
}

/** Acknowledge: records actor and timestamp, writes the history and the audit log (R-AL-5). */
export async function acknowledgeAlert(db: Db, ctx: RequestContext, id: string, note?: string): Promise<AlertView> {
  const rec = await findAlert(db, id);
  if (!rec) throw new ServiceError("not_found", "Alert not found");
  await requireProject(db, ctx.actor, rec.project_id, "data:comment");
  return db.transaction(async (tx) => {
    const done = await tx.execute(sql`
      UPDATE alerts SET status = 'acknowledged', acknowledged_at = now(), acknowledged_by = ${ctx.actor.id}::uuid, acknowledge_note = ${note ?? null}
      WHERE id = ${id}::uuid AND status = 'open'`);
    if (!done.rowCount) throw new ServiceError("conflict", "Only an open alert can be acknowledged");
    await tx.execute(sql`INSERT INTO alert_events (alert_id, type, actor_id, data) VALUES (${id}::uuid, 'acknowledged', ${ctx.actor.id}::uuid, ${JSON.stringify(note ? { note } : {})}::jsonb)`);
    const next = alertView((await findAlert(tx, id))!);
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: rec.country_id,
      projectId: rec.project_id,
      action: "alert.acknowledge",
      entityType: "alert",
      entityId: id,
      previous: alertView(rec),
      next,
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return next;
  });
}

/** Number of live alerts per unit (or site) for a map layer (R-MP-4). */
export async function activeAlertCounts(
  db: Executor,
  projectId: string,
  indicatorId: string,
  level: UnitLevel,
): Promise<Map<string, { total: number; critical: number }>> {
  const col = level === "site" ? sql`site_id` : sql`unit_id`;
  const r = await rows<{ id: string; total: number; critical: number }>(
    db,
    sql`SELECT ${col}::text AS id, count(*)::int AS total, count(*) FILTER (WHERE severity = 'critical')::int AS critical
        FROM alerts WHERE project_id = ${projectId}::uuid AND indicator_id = ${indicatorId}::uuid AND unit_level = ${level}::text
          AND status IN ('open', 'acknowledged') AND ${col} IS NOT NULL GROUP BY ${col}`,
  );
  return new Map(r.map((x) => [x.id, { total: x.total, critical: x.critical }]));
}

/** Active alerts of an indicator by the last day of their window (markers of the map time slider). */
export async function activeAlertDays(db: Executor, projectId: string, indicatorId: string): Promise<{ date: string; count: number; critical: number }[]> {
  return rows<{ date: string; count: number; critical: number }>(
    db,
    sql`SELECT window_end::text AS date, count(*)::int AS count, count(*) FILTER (WHERE severity = 'critical')::int AS critical
        FROM alerts WHERE project_id = ${projectId}::uuid AND indicator_id = ${indicatorId}::uuid AND status IN ('open', 'acknowledged')
        GROUP BY window_end ORDER BY window_end`,
  );
}

export async function activeAlertsForTarget(
  db: Executor,
  projectId: string,
  indicatorId: string,
  target: { unitId?: string | null; siteId?: string | null },
  _src: SourceRelations = PRODUCTION_SOURCE,
): Promise<AlertView[]> {
  void _src;
  const cond = target.siteId ? sql`a.site_id = ${target.siteId}::uuid` : target.unitId ? sql`a.unit_id = ${target.unitId}::uuid AND a.site_id IS NULL` : sql`a.unit_level = 'country'`;
  const list = await rows<AlertRecord>(
    db,
    sql`${SELECT} WHERE a.project_id = ${projectId}::uuid AND a.indicator_id = ${indicatorId}::uuid AND a.status IN ('open', 'acknowledged') AND ${cond}
        ORDER BY a.raised_at DESC`,
  );
  return list.map(alertView);
}

export type { AlertRecord };
