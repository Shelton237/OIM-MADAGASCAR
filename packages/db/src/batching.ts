import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { can, type DatasetState } from "@mdp/shared";
import { recordAudit } from "./audit";
import type { Db, Executor } from "./client";
import { auditActor, type RequestContext } from "./context";
import { ServiceError } from "./errors";
import { requireProject } from "./projects";
import { forms, projects, sites, type ProjectRow } from "./schema";
import { datasetBatchingRules, datasets } from "./schema-core";

/**
 * Automatic batching (lots): every submission of a project that belongs to no dataset is attached to the open batch of
 * its period and split key, the batch being created when missing. Rule per project (dataset_batching_rules), defaults
 * below. Used by the worker job `core.datasets.batch` (apps/worker/core) and by "Regrouper maintenant" (HTTP).
 *
 * Invariants:
 * - a submission already in a dataset is never moved (anti-join + ON CONFLICT DO NOTHING on the unique submission id);
 * - only batches created by the rule (batch_key not null) receive submissions: manual and demo datasets are never touched;
 * - a batch accepts submissions only while it is `ingested` or `provisional`. Once the latest batch of a key is closed
 *   (under review, validated, published or rejected), late arrivals go to a follow-up batch of the same period, code
 *   suffixed `-2`, `-3`..., and the closed batch gets a `dataset.auto_followup` audit event;
 * - one transaction per project, serialised by an advisory lock: running twice attaches nothing the second time.
 */

export const BATCH_PERIODS = ["day", "week", "month"] as const;
export type BatchPeriod = (typeof BATCH_PERIODS)[number];
export const BATCH_SPLITS = ["none", "form", "site"] as const;
export type BatchSplit = (typeof BATCH_SPLITS)[number];
export const BATCH_INITIAL_STATES = ["ingested", "provisional"] as const satisfies readonly DatasetState[];
/** A batch accepts new submissions only in these states; later states are closed (R-VW-5: no silent change). */
export const OPEN_BATCH_STATES: readonly DatasetState[] = ["ingested", "provisional"];
/** Tokens of the label pattern. Values are language-neutral (ISO periods, codes). */
export const BATCH_LABEL_TOKENS = ["project", "period", "split", "start", "end"] as const;
type LabelToken = (typeof BATCH_LABEL_TOKENS)[number];
/** Used when neither the rule nor DEFAULT_TIMEZONE gives a valid zone. */
export const FALLBACK_BATCHING_TIMEZONE = "Indian/Antananarivo";
/** Label of the split value of submissions without a monitoring site (split by site). */
export const NO_SITE_LABEL = "NA";
const MAX_CODE_LENGTH = 56;

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Default zone of a batching rule: DEFAULT_TIMEZONE from the environment when valid, else Indian/Antananarivo. */
export function defaultBatchingTimezone(env: Record<string, string | undefined> = process.env): string {
  const tz = env.DEFAULT_TIMEZONE?.trim();
  return tz && isTimeZone(tz) ? tz : FALLBACK_BATCHING_TIMEZONE;
}

const TOKEN_RE = /\{([^{}]*)\}/g;

/** Batching rule. Every field has a default, so `{}` is the default rule. */
export const batchingRuleSchema = z
  .object({
    period: z.enum(BATCH_PERIODS).default("week"),
    splitBy: z.enum(BATCH_SPLITS).default("form"),
    timezone: z
      .string()
      .trim()
      .min(1)
      .max(60)
      .refine(isTimeZone, "Unknown IANA time zone")
      .default(() => defaultBatchingTimezone()),
    /** When false the scheduled job skips the project; "Regrouper maintenant" still applies the rule on demand. */
    autoCreate: z.boolean().default(true),
    initialState: z.enum(BATCH_INITIAL_STATES).default("provisional"),
    labelPattern: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[A-Za-z0-9_.{}-]+$/, "Only letters, digits, - _ . and {tokens}")
      .default("{project}-{period}-{split}"),
  })
  .superRefine((rule, ctx) => {
    const tokens = [...rule.labelPattern.matchAll(TOKEN_RE)].map((m) => m[1] as string);
    for (const t of tokens) {
      if (!(BATCH_LABEL_TOKENS as readonly string[]).includes(t)) ctx.addIssue({ code: "custom", message: `Unknown token {${t}}`, path: ["labelPattern"] });
    }
    // The period (or its first day) keeps the codes of successive periods distinct.
    if (!tokens.includes("period") && !tokens.includes("start")) {
      ctx.addIssue({ code: "custom", message: "The label pattern must contain {period} or {start}", path: ["labelPattern"] });
    }
    // Without the split value, the batches of one period would only differ by an arbitrary suffix.
    if (rule.splitBy !== "none" && !tokens.includes("split")) {
      ctx.addIssue({ code: "custom", message: "The label pattern must contain {split} when batches are split", path: ["labelPattern"] });
    }
  });

export type BatchingRule = z.output<typeof batchingRuleSchema>;
export type BatchingRuleInput = z.input<typeof batchingRuleSchema>;

export function defaultBatchingRule(): BatchingRule {
  return batchingRuleSchema.parse({});
}

/** Stored rule over the defaults; an invalid stored value (edited by hand) falls back to the defaults. */
export function resolveBatchingRule(stored: unknown): BatchingRule {
  const parsed = batchingRuleSchema.safeParse(stored && typeof stored === "object" ? stored : {});
  return parsed.success ? parsed.data : defaultBatchingRule();
}

export async function loadBatchingRule(db: Executor, projectId: string): Promise<{ rule: BatchingRule; isDefault: boolean }> {
  const [row] = await db.select({ rule: datasetBatchingRules.rule }).from(datasetBatchingRules).where(eq(datasetBatchingRules.projectId, projectId));
  return row ? { rule: resolveBatchingRule(row.rule), isDefault: false } : { rule: defaultBatchingRule(), isDefault: true };
}

// ------------------------------------------------------------------------------------------------ periods and labels

const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

/** Last day of the period starting on `start` (ISO date). */
export function periodEnd(period: BatchPeriod, start: string): string {
  if (period === "day") return start;
  if (period === "week") return isoDay(dayMs(start) + 6 * DAY_MS);
  const d = new Date(dayMs(start));
  return isoDay(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
}

/** Language-neutral period label: `2026-03-02` (day), `2026-W10` (ISO week), `2026-03` (month). */
export function periodLabel(period: BatchPeriod, start: string): string {
  if (period === "day") return start;
  if (period === "month") return start.slice(0, 7);
  // ISO 8601: the week belongs to the year of its Thursday; week 1 holds the first Thursday of the year.
  const thursday = dayMs(start) + 3 * DAY_MS;
  const year = new Date(thursday).getUTCFullYear();
  const week = Math.floor((thursday - Date.UTC(year, 0, 1)) / DAY_MS / 7) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** Batch code from the label pattern: unsafe characters become "-", repeated separators collapse, ends are trimmed. */
export function batchCode(pattern: string, values: Record<LabelToken, string>): string {
  const raw = pattern.replace(TOKEN_RE, (_, token: string) => values[token as LabelToken] ?? "");
  const code = raw
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/([-_.])[-_.]+/g, "$1")
    .replace(/^[-_.]+|[-_.]+$/g, "")
    .slice(0, MAX_CODE_LENGTH)
    .replace(/[-_.]+$/g, "");
  return code || "LOT";
}

// ------------------------------------------------------------------------------------------------ SQL fragments

/** Day of a submission: normalised event date, else the submission time in the zone of the rule. */
function daySql(tz: string): SQL {
  return sql`COALESCE(s.event_date, (s.submitted_at AT TIME ZONE ${tz}::text)::date)`;
}

/** First day of the period of `d` (fixed fragments chosen from the enum, never user text). */
function periodStartSql(period: BatchPeriod, d: SQL): SQL {
  if (period === "day") return d;
  if (period === "week") return sql`(${d} - (extract(isodow from ${d})::int - 1))`;
  return sql`date_trunc('month', ${d})::date`;
}

function splitSql(split: BatchSplit): SQL {
  if (split === "form") return sql`s.form_id`;
  if (split === "site") return sql`s.site_id`;
  return sql`NULL::uuid`;
}

/** Unbatched submissions of a project (not linked to any dataset), whatever their normalisation status. */
function unbatchedWhere(projectId: string): SQL {
  // Usable rows only (migration 0070): a superseded revision or a submission deleted in KoBo is never batched;
  // the live revision of an edit inherits the batch of the one it replaces (ingestion).
  return sql`s.project_id = ${projectId}::uuid AND s.superseded_by IS NULL AND s.kobo_deleted_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM dataset_submissions ds WHERE ds.submission_id = s.id)`;
}

export async function countUnbatched(db: Executor, projectId: string): Promise<number> {
  const res = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM submissions s WHERE ${unbatchedWhere(projectId)}`);
  return Number(res.rows[0]?.n ?? 0);
}

// ------------------------------------------------------------------------------------------------ run

export type BatchingTrigger = "schedule" | "manual";

export interface BatchingRunResult {
  projectId: string;
  /** Submissions that had no dataset when the run started. */
  candidates: number;
  attached: number;
  created: { id: string; code: string; followUpOf: string | null }[];
  /** Datasets that received submissions (created or existing). */
  datasets: number;
}

type Group = {
  batch_key: string;
  period_start: string;
  split_id: string | null;
  n: number;
};

interface Target {
  datasetId: string;
  code: string;
  created: boolean;
  /** Closed batch this follow-up continues, if any. */
  closed: { id: string; code: string; state: DatasetState } | null;
}

async function splitLabels(tx: Executor, split: BatchSplit, ids: string[]): Promise<Map<string, string>> {
  if (split === "none" || !ids.length) return new Map();
  if (split === "form") {
    const rows = await tx.select({ id: forms.id, xform: forms.xformIdString, uid: forms.assetUid }).from(forms).where(inArray(forms.id, ids));
    return new Map(rows.map((r) => [r.id, r.xform?.trim() || r.uid]));
  }
  const rows = await tx.select({ id: sites.id, code: sites.code }).from(sites).where(inArray(sites.id, ids));
  return new Map(rows.map((r) => [r.id, r.code]));
}

/** Inserts a batch, trying alternative codes when the preferred one is taken by another dataset of the project. */
async function insertBatch(
  tx: Executor,
  values: Omit<typeof datasets.$inferInsert, "code" | "name">,
  preferredCode: string,
): Promise<{ id: string; code: string }> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = attempt === 0 ? preferredCode : `${preferredCode}.${attempt + 1}`;
    const [row] = await tx
      .insert(datasets)
      .values({ ...values, code, name: code })
      .onConflictDoNothing()
      .returning({ id: datasets.id, code: datasets.code });
    if (row) return row;
  }
  throw new ServiceError("conflict", `No free dataset code for ${preferredCode}`);
}

/**
 * Applies the project's batching rule once. `ctx` is the user of "Regrouper maintenant" (audit actor), null for the
 * scheduled job. Idempotent and transactional; the heavy steps are set-based (one scan of the unbatched submissions,
 * one INSERT ... SELECT for all attachments), only the creation of the few new batches loops.
 */
export async function runBatching(db: Db, projectId: string, opts: { ctx?: RequestContext | null; trigger?: BatchingTrigger } = {}): Promise<BatchingRunResult> {
  const ctx = opts.ctx ?? null;
  const trigger: BatchingTrigger = opts.trigger ?? (ctx ? "manual" : "schedule");
  const actorId = ctx?.actor.id ?? null;
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`mdp.batching:${projectId}`}))`);
    const [project] = await tx.select().from(projects).where(eq(projects.id, projectId));
    if (!project) throw new ServiceError("not_found", "Project not found");
    const { rule } = await loadBatchingRule(tx, projectId);
    const result: BatchingRunResult = { projectId, candidates: 0, attached: 0, created: [], datasets: 0 };

    // 1. Unbatched submissions with their batch key, materialised once for the grouping and the attachment.
    await tx.execute(sql`CREATE TEMP TABLE mdp_batch_candidates (id uuid NOT NULL, batch_key text NOT NULL, period_start date NOT NULL, split_id uuid) ON COMMIT DROP`);
    const day = daySql(rule.timezone);
    await tx.execute(sql`
      INSERT INTO mdp_batch_candidates (id, batch_key, period_start, split_id)
      SELECT p.id, ${rule.period}::text || '|' || to_char(p.period_start, 'YYYY-MM-DD') || '|' || ${rule.splitBy}::text || '|' || COALESCE(p.split_id::text, ''),
             p.period_start, p.split_id
      FROM (SELECT s.id, ${periodStartSql(rule.period, day)} AS period_start, ${splitSql(rule.splitBy)} AS split_id
            FROM submissions s WHERE ${unbatchedWhere(projectId)}) p`);
    const groups = (
      await tx.execute<Group>(sql`
        SELECT batch_key, to_char(period_start, 'YYYY-MM-DD') AS period_start, split_id::text AS split_id, count(*)::int AS n
        FROM mdp_batch_candidates GROUP BY batch_key, period_start, split_id ORDER BY period_start, batch_key`)
    ).rows;
    if (!groups.length) return result;
    result.candidates = groups.reduce((sum, g) => sum + Number(g.n), 0);

    // 2. Existing batches of these keys, locked so that no transition closes one while submissions are added.
    const keys = groups.map((g) => g.batch_key);
    const existing = await tx
      .select({ id: datasets.id, code: datasets.code, state: datasets.state, batchKey: datasets.batchKey, batchSeq: datasets.batchSeq })
      .from(datasets)
      .where(and(eq(datasets.projectId, projectId), inArray(datasets.batchKey, keys)))
      .orderBy(asc(datasets.batchKey), asc(datasets.batchSeq))
      .for("update");
    const byKey = new Map<string, typeof existing>();
    for (const d of existing) byKey.set(d.batchKey as string, [...(byKey.get(d.batchKey as string) ?? []), d]);

    // 3. Target batch per key: the latest open batch, else a new one (follow-up when an earlier one is closed).
    const labels = await splitLabels(tx, rule.splitBy, [...new Set(groups.map((g) => g.split_id).filter((x): x is string => !!x))]);
    const now = new Date();
    const targets = new Map<string, Target>();
    for (const g of groups) {
      const batches = byKey.get(g.batch_key) ?? [];
      const open = [...batches].reverse().find((b) => OPEN_BATCH_STATES.includes(b.state));
      if (open) {
        targets.set(g.batch_key, { datasetId: open.id, code: open.code, created: false, closed: null });
        continue;
      }
      const last = batches[batches.length - 1];
      const seq = (last?.batchSeq ?? 0) + 1;
      const end = periodEnd(rule.period, g.period_start);
      const splitLabel = rule.splitBy === "none" ? "" : g.split_id ? (labels.get(g.split_id) ?? g.split_id.slice(0, 8)) : NO_SITE_LABEL;
      const base = batchCode(rule.labelPattern, {
        project: project.code,
        period: periodLabel(rule.period, g.period_start),
        split: splitLabel,
        start: g.period_start,
        end,
      });
      const row = await insertBatch(
        tx,
        {
          countryId: project.countryId,
          projectId,
          periodLabel: g.period_start === end ? g.period_start : `${g.period_start} / ${end}`,
          periodStart: g.period_start,
          periodEnd: end,
          state: rule.initialState,
          stateChangedAt: now,
          createdBy: actorId,
          lastAction: "auto_created",
          lastActionAt: now,
          lastActionBy: actorId,
          batchKey: g.batch_key,
          batchSeq: seq,
        },
        seq > 1 ? `${base}-${seq}` : base,
      );
      const closed = last ? { id: last.id, code: last.code, state: last.state } : null;
      targets.set(g.batch_key, { datasetId: row.id, code: row.code, created: true, closed });
      result.created.push({ id: row.id, code: row.code, followUpOf: closed?.code ?? null });
      await recordAudit(tx, {
        actor: ctx ? auditActor(ctx.actor) : null,
        countryId: project.countryId,
        projectId,
        action: "dataset.auto_create",
        entityType: "dataset",
        entityId: row.id,
        next: {
          code: row.code,
          state: rule.initialState,
          periodLabel: periodLabel(rule.period, g.period_start),
          periodStart: g.period_start,
          periodEnd: end,
          split: rule.splitBy === "none" ? null : splitLabel,
          rule: { period: rule.period, splitBy: rule.splitBy, timezone: rule.timezone },
          followUpOf: closed?.code ?? null,
          trigger,
        },
        ip: ctx?.ip,
        requestId: ctx?.requestId,
      });
    }

    // 4. All attachments in one statement. A submission linked meanwhile (manual attach) is skipped, never moved.
    const map = [...targets].map(([batch_key, t]) => ({ batch_key, dataset_id: t.datasetId }));
    const attached = (
      await tx.execute<{ dataset_id: string; n: number }>(sql`
        WITH m AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(map)}::jsonb) AS m(batch_key text, dataset_id uuid)),
        ins AS (
          INSERT INTO dataset_submissions (dataset_id, submission_id, added_by)
          SELECT m.dataset_id, c.id, ${actorId}::uuid FROM mdp_batch_candidates c JOIN m ON m.batch_key = c.batch_key
          ON CONFLICT DO NOTHING
          RETURNING dataset_id)
        SELECT dataset_id::text AS dataset_id, count(*)::int AS n FROM ins GROUP BY dataset_id`)
    ).rows;
    const countOf = new Map(attached.map((r) => [r.dataset_id, Number(r.n)]));
    result.attached = attached.reduce((sum, r) => sum + Number(r.n), 0);
    result.datasets = attached.length;

    const touchedExisting = [...targets.values()].filter((t) => !t.created && countOf.get(t.datasetId)).map((t) => t.datasetId);
    if (touchedExisting.length) {
      await tx
        .update(datasets)
        .set({ updatedAt: now, lastAction: "auto_attached", lastActionAt: now, lastActionBy: actorId })
        .where(inArray(datasets.id, touchedExisting));
    }

    // 5. Audit: attachments per batch, and the closed batch whose late arrivals went to a follow-up.
    for (const t of targets.values()) {
      const n = countOf.get(t.datasetId) ?? 0;
      if (n > 0) {
        await recordAudit(tx, {
          actor: ctx ? auditActor(ctx.actor) : null,
          countryId: project.countryId,
          projectId,
          action: "dataset.auto_attach",
          entityType: "dataset",
          entityId: t.datasetId,
          next: { attached: n, rule: { period: rule.period, splitBy: rule.splitBy }, trigger },
          ip: ctx?.ip,
          requestId: ctx?.requestId,
        });
      }
      if (t.created && t.closed) {
        await recordAudit(tx, {
          actor: ctx ? auditActor(ctx.actor) : null,
          countryId: project.countryId,
          projectId,
          action: "dataset.auto_followup",
          entityType: "dataset",
          entityId: t.closed.id,
          next: { followUpId: t.datasetId, followUpCode: t.code, attached: n, closedState: t.closed.state, trigger },
          ip: ctx?.ip,
          requestId: ctx?.requestId,
        });
      }
    }
    return result;
  });
}

// ------------------------------------------------------------------------------------------------ HTTP services

export interface BatchingStatus {
  projectId: string;
  rule: BatchingRule;
  isDefault: boolean;
  /** Submissions of the project that belong to no dataset (invisible to most roles, never exportable). */
  unbatched: number;
  /** Whether the caller may change the rule (workflow:configure); running it needs dataset:manage. */
  canConfigure: boolean;
}

async function statusOf(db: Executor, ctx: RequestContext, project: ProjectRow): Promise<BatchingStatus> {
  const [{ rule, isDefault }, unbatched] = await Promise.all([loadBatchingRule(db, project.id), countUnbatched(db, project.id)]);
  return { projectId: project.id, rule, isDefault, unbatched, canConfigure: can(ctx.actor, "workflow:configure", project) };
}

/** Rule and unbatched count for the Validation screen (dataset:manage). */
export async function getBatchingStatus(db: Executor, ctx: RequestContext, projectId: string): Promise<BatchingStatus> {
  const project = await requireProject(db, ctx.actor, projectId, "dataset:manage");
  return statusOf(db, ctx, project);
}

/** Replaces the project's batching rule (workflow:configure). Audited with previous and new values. */
export async function updateBatchingRule(db: Db, ctx: RequestContext, projectId: string, input: BatchingRuleInput): Promise<BatchingStatus> {
  const project = await requireProject(db, ctx.actor, projectId, "workflow:configure");
  const parsed = batchingRuleSchema.safeParse(input);
  if (!parsed.success) {
    throw new ServiceError("validation_failed", "Invalid batching rule", parsed.error.issues.map((i) => ({ path: i.path, message: i.message })));
  }
  const next = parsed.data;
  // The zone must also be known to PostgreSQL, which computes the periods.
  const known = await db.execute<{ ok: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = ${next.timezone}) AS ok`);
  if (!known.rows[0]?.ok) throw new ServiceError("validation_failed", "Invalid batching rule", [{ path: ["timezone"], message: "Unknown time zone" }]);
  await db.transaction(async (tx) => {
    const previous = await loadBatchingRule(tx, projectId);
    await tx
      .insert(datasetBatchingRules)
      .values({ projectId, countryId: project.countryId, rule: next, updatedBy: ctx.actor.id })
      .onConflictDoUpdate({ target: datasetBatchingRules.projectId, set: { rule: next, updatedBy: ctx.actor.id, updatedAt: new Date() } });
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: project.countryId,
      projectId,
      action: "dataset_batching.rule_update",
      entityType: "dataset_batching_rule",
      entityId: projectId,
      previous: previous.isDefault ? null : previous.rule,
      next,
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
  });
  return statusOf(db, ctx, project);
}

/** "Regrouper maintenant": applies the rule now, even when the automatic run is off (dataset:manage). */
export async function runBatchingNow(db: Db, ctx: RequestContext, projectId: string): Promise<BatchingRunResult & { unbatched: number }> {
  await requireProject(db, ctx.actor, projectId, "dataset:manage");
  const result = await runBatching(db, projectId, { ctx, trigger: "manual" });
  return { ...result, unbatched: await countUnbatched(db, projectId) };
}

/**
 * Scheduled run: every active project whose rule has `autoCreate` (or only `projectId` when given; `force` ignores
 * `autoCreate`, for a run requested through the queue). A failing project is reported and does not stop the others.
 */
export async function runScheduledBatching(
  db: Db,
  opts: { projectId?: string; force?: boolean } = {},
): Promise<{ results: BatchingRunResult[]; errors: { projectId: string; message: string }[] }> {
  const rows = await db
    .select({ id: projects.id, rule: datasetBatchingRules.rule })
    .from(projects)
    .leftJoin(datasetBatchingRules, eq(datasetBatchingRules.projectId, projects.id))
    .where(opts.projectId ? eq(projects.id, opts.projectId) : eq(projects.status, "active"));
  const results: BatchingRunResult[] = [];
  const errors: { projectId: string; message: string }[] = [];
  for (const row of rows) {
    const rule = row.rule === null ? defaultBatchingRule() : resolveBatchingRule(row.rule);
    if (!rule.autoCreate && !opts.force) continue;
    try {
      results.push(await runBatching(db, row.id, { trigger: "schedule" }));
    } catch (err) {
      errors.push({ projectId: row.id, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return { results, errors };
}
