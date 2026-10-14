import { sql } from "drizzle-orm";
import { enqueueNotification, type Db, type Executor, type GatewayRecipient } from "@mdp/db";
import { isEmailRecipient, type UnitLevel } from "@mdp/shared";
import { queryFacts, valueOf, type FactRow } from "./facts";
import { sitesById, unitsById } from "./geo";
import { findIndicator, type IndicatorRecord } from "./indicators";
import type { AlertNotificationPayload } from "./notify";
import { addDays, todayInZone } from "./periods";
import { evaluateRule, windowDays, type RuleOutcome } from "./rules";
import { PRODUCTION_SOURCE, rows, uuidArray, type SourceRelations } from "./source";
import { findThresholdRecord, type ThresholdRecord } from "./thresholds";

/**
 * Evaluation of thresholds against the aggregates (R-AL-2, R-AL-3) and alert life cycle (R-AL-4, R-AL-5, R-AL-8):
 *   raised -> (repeated notifications, at most one per min interval) -> acknowledged -> resolved when the condition clears.
 * A condition is (threshold, unit level, unit or site). At most one live alert exists per condition.
 */

export interface EvaluateOptions {
  src?: SourceRelations;
  now?: Date;
  /** Day used as "today" (project time zone). */
  today?: string;
  appBaseUrl?: string;
}

export interface EvaluateResult {
  thresholds: number;
  raised: number;
  repeated: number;
  resolved: number;
  suppressed: number;
  notificationsQueued: number;
}

interface LiveAlert {
  id: string;
  unit_id: string | null;
  site_id: string | null;
  status: "open" | "acknowledged";
  last_notified_at: Date | null;
}

const key = (unitId: string | null, siteId: string | null) => `${unitId ?? ""}|${siteId ?? ""}`;

async function windowValues(
  db: Executor,
  src: SourceRelations,
  ind: IndicatorRecord,
  t: ThresholdRecord,
  from: string,
  to: string,
): Promise<Map<string, number | null>> {
  const isSite = t.target_level === "site";
  const res = await queryFacts(db, {
    src,
    indicator: ind,
    grain: "day",
    from,
    to,
    level: t.target_level,
    siteIds: isSite && t.target_ids ? t.target_ids : null,
    states: t.states,
    groupBy: t.target_level === "country" ? [] : [isSite ? "site" : "unit"],
  });
  const out = new Map<string, number | null>();
  for (const r of res.rows as FactRow[]) {
    if (!isSite && t.target_ids && r.unitId && !t.target_ids.includes(r.unitId)) continue;
    out.set(isSite ? key(null, r.siteId) : key(r.unitId, null), valueOf(ind, r));
  }
  return out;
}

/**
 * Projects whose alerts are scripted (the demonstration project: its data stops in June 2026, so a live evaluation against
 * "today" would resolve its alerts at once) opt out with `settings.analytics.evaluateAlerts = false`.
 */
export async function alertEvaluationEnabled(db: Executor, projectId: string): Promise<boolean> {
  const [r] = await rows<{ v: string | null }>(db, sql`SELECT settings #>> '{analytics,evaluateAlerts}' AS v FROM projects WHERE id = ${projectId}::uuid`);
  return r?.v !== "false";
}

export async function evaluateThreshold(db: Db, thresholdId: string, opts: EvaluateOptions = {}): Promise<EvaluateResult> {
  const result: EvaluateResult = { thresholds: 0, raised: 0, repeated: 0, resolved: 0, suppressed: 0, notificationsQueued: 0 };
  const src = opts.src ?? PRODUCTION_SOURCE;
  const now = opts.now ?? new Date();
  const today = opts.today ?? todayInZone(now);
  const t = await findThresholdRecord(db, thresholdId);
  if (!t) return result;
  if (!(await alertEvaluationEnabled(db, t.project_id))) return result;
  result.thresholds = 1;
  const ind = await findIndicator(db, t.indicator_id);
  const level: UnitLevel = t.target_level;
  const live = await rows<LiveAlert>(
    db,
    sql`SELECT id, unit_id, site_id, status, last_notified_at FROM alerts WHERE threshold_id = ${t.id}::uuid AND status IN ('open', 'acknowledged')`,
  );
  const liveByKey = new Map(live.map((a) => [key(a.unit_id, a.site_id), a]));

  // A disabled threshold, or one whose indicator is gone, clears its alerts.
  if (!t.enabled || !ind || ind.status !== "active") {
    for (const a of live) await resolve(db, a.id, now, { reason: t.enabled ? "indicator_unavailable" : "threshold_disabled" }, result);
    return result;
  }

  const days = windowDays(t.rule);
  const curFrom = addDays(today, -(days - 1));
  const cur = await windowValues(db, src, ind, t, curFrom, today);
  const prev = t.rule.type === "relative" ? await windowValues(db, src, ind, t, addDays(today, -(2 * days - 1)), addDays(today, -days)) : new Map<string, number | null>();

  const targets = new Set<string>([...cur.keys(), ...prev.keys()]);
  if (t.target_ids) for (const id of t.target_ids) targets.add(level === "site" ? key(null, id) : key(id, null));
  if (level === "country") targets.add(key(null, null));
  for (const k of liveByKey.keys()) targets.add(k);

  const unitIds = [...targets].map((k) => k.split("|")[0]).filter((x): x is string => Boolean(x));
  const siteIds = [...targets].map((k) => k.split("|")[1]).filter((x): x is string => Boolean(x));
  const unitNames = await unitsById(db, src, unitIds);
  const siteNames = await sitesById(db, src, siteIds);

  for (const k of targets) {
    const [unitId, siteId] = k.split("|") as [string, string];
    const targetId = level === "site" ? siteId : unitId;
    const override = t.overrides.find((o) => o.targetId === targetId);
    const zero = ind.kind === "ratio" ? null : 0;
    const outcome = evaluateRule(t.rule, cur.get(k) ?? zero, t.rule.type === "relative" ? (prev.get(k) ?? zero) : null, override);
    const existing = liveByKey.get(k);
    const targetName = level === "country" ? null : level === "site" ? (siteNames.get(siteId)?.name ?? null) : (unitNames.get(unitId)?.name ?? null);

    if (outcome.breached && !existing) {
      await raise(db, t, ind, { unitId: unitId || null, siteId: siteId || null, targetName }, outcome, { from: curFrom, to: today }, now, opts, result);
    } else if (outcome.breached && existing) {
      await touch(db, t, ind, existing, targetName, outcome, { from: curFrom, to: today }, now, opts, result);
    } else if (!outcome.breached && existing) {
      await resolve(db, existing.id, now, { value: outcome.value, reason: "condition_cleared" }, result);
    }
  }
  return result;
}

/** Evaluates every enabled threshold of a project (after an aggregate refresh). */
export async function evaluateProject(db: Db, projectId: string, opts: EvaluateOptions = {}): Promise<EvaluateResult> {
  const total: EvaluateResult = { thresholds: 0, raised: 0, repeated: 0, resolved: 0, suppressed: 0, notificationsQueued: 0 };
  if (!(await alertEvaluationEnabled(db, projectId))) return total;
  const list = await rows<{ id: string }>(db, sql`SELECT id FROM thresholds WHERE project_id = ${projectId}::uuid`);
  for (const t of list) {
    const r = await evaluateThreshold(db, t.id, opts);
    for (const k of Object.keys(total) as (keyof EvaluateResult)[]) total[k] += r[k];
  }
  return total;
}

function payloadOf(t: ThresholdRecord, ind: IndicatorRecord, targetName: string | null, o: RuleOutcome, w: { from: string; to: string }, alertId: string, base: string): AlertNotificationPayload {
  return {
    thresholdName: t.name,
    indicatorName: ind.name,
    unit: ind.unit,
    targetName,
    targetLevel: t.target_level,
    ruleType: t.rule.type,
    value: o.value,
    baseline: o.baseline,
    changePct: o.changePct,
    windowStart: w.from,
    windowEnd: w.to,
    severity: t.severity,
    link: `${base.replace(/\/$/, "")}/?alert=${alertId}`,
  };
}

/**
 * Threshold recipients as gateway recipients: external e-mail addresses (historical entries), roles of the project,
 * and users, kept only while they can read the project (a former member no longer receives its alerts).
 */
async function gatewayRecipients(db: Executor, t: ThresholdRecord): Promise<GatewayRecipient[]> {
  const out: GatewayRecipient[] = [];
  const userIds: string[] = [];
  for (const r of t.recipients) {
    if (isEmailRecipient(r)) out.push({ kind: "email", address: r.address });
    else if (r.kind === "role") out.push({ kind: "role", role: r.role });
    else userIds.push(r.userId);
  }
  if (userIds.length) {
    const allowed = await rows<{ user_id: string }>(
      db,
      sql`SELECT DISTINCT m.user_id FROM memberships m
          WHERE m.user_id = ANY(${uuidArray(userIds)}) AND (m.project_id = ${t.project_id}::uuid OR (m.project_id IS NULL AND m.role = 'administrator'))`,
    );
    for (const a of allowed) out.push({ kind: "user", userId: a.user_id });
  }
  return out;
}

/** Queues the alert message through the notification gateway (one outbox for every channel, ADR-0021). */
async function queue(db: Executor, t: ThresholdRecord, alertId: string, kind: "raised" | "repeated", payload: AlertNotificationPayload, now: Date): Promise<number> {
  const recipients = await gatewayRecipients(db, t);
  if (!recipients.length) return 0;
  return enqueueNotification(db, {
    source: "alert",
    event: kind === "raised" ? "alert_raised" : "alert_repeated",
    countryId: t.country_id,
    projectId: t.project_id,
    alertId,
    priority: t.severity === "critical" ? "critical" : "normal",
    recipients,
    payload: { ...payload },
    dedupeKey: `alert:${alertId}:${kind}:${now.getTime()}`,
    now,
  });
}

const event = (db: Executor, alertId: string, type: string, data: Record<string, unknown>, at: Date) =>
  db.execute(sql`INSERT INTO alert_events (alert_id, type, at, data) VALUES (${alertId}::uuid, ${type}, ${at.toISOString()}::timestamptz, ${JSON.stringify(data)}::jsonb)`);

async function raise(
  db: Db,
  t: ThresholdRecord,
  ind: IndicatorRecord,
  target: { unitId: string | null; siteId: string | null; targetName: string | null },
  o: RuleOutcome,
  w: { from: string; to: string },
  now: Date,
  opts: EvaluateOptions,
  result: EvaluateResult,
): Promise<void> {
  await db.transaction(async (tx) => {
    // Minimum interval for the same condition, across alerts: a condition that flaps does not re-notify (R-AL-8).
    const [prior] = await rows<{ last: Date | null }>(
      tx,
      sql`SELECT max(last_notified_at) AS last FROM alerts WHERE threshold_id = ${t.id}::uuid AND unit_level = ${t.target_level}::text
          AND unit_id IS NOT DISTINCT FROM ${target.unitId}::uuid AND site_id IS NOT DISTINCT FROM ${target.siteId}::uuid`,
    );
    const lastNotified = prior?.last ?? null;
    const withinInterval = lastNotified !== null && now.getTime() - lastNotified.getTime() < t.min_repeat_minutes * 60_000;
    const [a] = await rows<{ id: string }>(
      tx,
      sql`INSERT INTO alerts (country_id, project_id, threshold_id, indicator_id, severity, status, unit_level, unit_id, site_id, target_name, rule_type,
            value, baseline, change_pct, window_start, window_end, raised_at, last_evaluated_at, last_notified_at)
          VALUES (${t.country_id}::uuid, ${t.project_id}::uuid, ${t.id}::uuid, ${t.indicator_id}::uuid, ${t.severity}, 'open', ${t.target_level}, ${target.unitId}::uuid,
            ${target.siteId}::uuid, ${target.targetName}, ${t.rule.type}, ${o.value}, ${o.baseline}, ${o.changePct}, ${w.from}::date, ${w.to}::date,
            ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz, ${withinInterval ? lastNotified!.toISOString() : null}::timestamptz)
          RETURNING id`,
    );
    const id = a!.id;
    await event(tx, id, "raised", { value: o.value, baseline: o.baseline, changePct: o.changePct }, now);
    result.raised++;
    if (withinInterval) {
      await event(tx, id, "notification_suppressed", { reason: "min_interval", lastNotifiedAt: lastNotified!.toISOString() }, now);
      result.suppressed++;
      return;
    }
    const n = await queue(tx, t, id, "raised", payloadOf(t, ind, target.targetName, o, w, id, opts.appBaseUrl ?? process.env.APP_BASE_URL ?? ""), now);
    if (n > 0) {
      await tx.execute(sql`UPDATE alerts SET last_notified_at = ${now.toISOString()}::timestamptz WHERE id = ${id}::uuid`);
      await event(tx, id, "notified", { recipients: n }, now);
      result.notificationsQueued += n;
    }
  });
}

async function touch(
  db: Db,
  t: ThresholdRecord,
  ind: IndicatorRecord,
  a: LiveAlert,
  targetName: string | null,
  o: RuleOutcome,
  w: { from: string; to: string },
  now: Date,
  opts: EvaluateOptions,
  result: EvaluateResult,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      UPDATE alerts SET value = ${o.value}, baseline = ${o.baseline}, change_pct = ${o.changePct}, window_start = ${w.from}::date, window_end = ${w.to}::date,
        last_evaluated_at = ${now.toISOString()}::timestamptz WHERE id = ${a.id}::uuid`);
    // Repeat notifications only while nobody has taken the alert in charge, and not more often than the minimum interval.
    const due = a.status === "open" && t.recipients.length > 0 && (a.last_notified_at === null || now.getTime() - a.last_notified_at.getTime() >= t.min_repeat_minutes * 60_000);
    if (!due) return;
    const n = await queue(tx, t, a.id, "repeated", payloadOf(t, ind, targetName, o, w, a.id, opts.appBaseUrl ?? process.env.APP_BASE_URL ?? ""), now);
    await tx.execute(sql`UPDATE alerts SET last_notified_at = ${now.toISOString()}::timestamptz WHERE id = ${a.id}::uuid`);
    await event(tx, a.id, "repeated", { value: o.value }, now);
    await event(tx, a.id, "notified", { recipients: n }, now);
    result.repeated++;
    result.notificationsQueued += n;
  });
}

async function resolve(db: Db, alertId: string, now: Date, data: Record<string, unknown>, result: EvaluateResult): Promise<void> {
  await db.transaction(async (tx) => {
    const r = await tx.execute(sql`UPDATE alerts SET status = 'resolved', resolved_at = ${now.toISOString()}::timestamptz, last_evaluated_at = ${now.toISOString()}::timestamptz
                                    WHERE id = ${alertId}::uuid AND status IN ('open', 'acknowledged')`);
    if (!r.rowCount) return;
    await event(tx, alertId, "resolved", data, now);
    result.resolved++;
  });
}
