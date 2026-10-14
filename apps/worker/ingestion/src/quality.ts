import { sql } from "drizzle-orm";
import type { Executor } from "@mdp/db";
import {
  DEFAULT_OUTLIER_ZSCORE,
  OUTLIER_MIN_SAMPLE,
  QUALITY_METRIC_FLAGS,
  ruleFlag,
  type NormalisationConfig,
  type QualityRule,
} from "@mdp/shared";
import type { DerivedSchema } from "./derive";
import { getValue, isExcludedKey, type Payload } from "./normalise";
import { sha256 } from "./text";

/**
 * Data quality at normalisation (ADR-0019): delay, completeness, duplicate signature and the configured validation
 * rules of a form. The pure functions are shared by ingestion and reprocessing; the two database helpers (outlier
 * statistics, duplicate lookup) read only usable rows (ADR-0010).
 */

/** An answer counts when present and not empty (null, "", whitespace and [] are unanswered). */
export function isAnswered(v: unknown): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v === "string") return v.trim() !== "";
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

function toNumber(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v.trim()) : NaN;
  return Number.isFinite(n) ? n : null;
}

const NOT_AN_ANSWER = new Set(["note", "calculate", "group", "repeat"]);

/**
 * Questions counted by the completeness: the configured `requiredFields`, else the questions marked required in the
 * XLSForm version of the submission that sit outside repeats and under no `relevant` condition (a skipped conditional
 * question is not missing). Questions excluded as personal data never count: they are removed before storage.
 */
export function requiredFieldsOf(cfg: Pick<NormalisationConfig, "requiredFields" | "excludeFields">, schema: DerivedSchema | null): string[] {
  const list =
    cfg.requiredFields ??
    (schema?.fields ?? []).filter((f) => f.kind === "question" && f.required && !f.repeatPath && !f.conditional && !NOT_AN_ANSWER.has(f.dataType)).map((f) => f.path);
  const excluded = cfg.excludeFields ?? [];
  return [...new Set(list)].filter((p) => !isExcludedKey(p, excluded));
}

/** Share of `required` answered (0..1, four decimals); null when nothing is required. */
export function completenessOf(payload: Payload, required: readonly string[]): { completeness: number | null; missing: string[] } {
  if (!required.length) return { completeness: null, missing: [] };
  const missing = required.filter((p) => !isAnswered(getValue(payload, p)));
  return { completeness: Math.round(((required.length - missing.length) / required.length) * 10_000) / 10_000, missing };
}

/** Hours from the observation to the submission (two decimals); null when the observation time is not known. */
export function delayHoursOf(submittedAt: Date, time: { at: Date | null; flags: readonly string[] }): number | null {
  if (!time.at || time.flags.includes("event_time_from_submission")) return null;
  return Math.round(((new Date(submittedAt).getTime() - new Date(time.at).getTime()) / 3_600_000) * 100) / 100;
}

const regexCache = new Map<string, RegExp>();
function wholeMatch(pattern: string): RegExp {
  let re = regexCache.get(pattern);
  if (!re) {
    re = new RegExp(`^(?:${pattern})$`, "u");
    if (regexCache.size > 500) regexCache.clear();
    regexCache.set(pattern, re);
  }
  return re;
}

/** Mean and sample standard deviation of the recent usable answers to a question of a form. */
export interface FieldStats {
  n: number;
  mean: number;
  sd: number;
}

/**
 * Flags of the failed rules, `<kind>:<field>`, in rule order and without repetition. A missing answer fails only a
 * `required` rule. `stats` gives the reference of `outlier` rules (keyed by field); without enough history
 * (OUTLIER_MIN_SAMPLE) or with no spread, no outlier is reported.
 */
export function evaluateRules(payload: Payload, rules: readonly QualityRule[], stats: ReadonlyMap<string, FieldStats> = new Map()): string[] {
  const flags: string[] = [];
  const add = (r: QualityRule) => {
    const f = ruleFlag(r.kind, r.field);
    if (!flags.includes(f)) flags.push(f);
  };
  for (const r of rules) {
    const v = getValue(payload, r.field);
    if (!isAnswered(v)) {
      if (r.kind === "required") add(r);
      continue;
    }
    if (r.kind === "range") {
      const n = toNumber(v);
      if (n === null || (r.min !== undefined && n < r.min) || (r.max !== undefined && n > r.max)) add(r);
    } else if (r.kind === "regex" && r.pattern) {
      const text = (typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v)).slice(0, 1000);
      if (!wholeMatch(r.pattern).test(text)) add(r);
    } else if (r.kind === "outlier") {
      const n = toNumber(v);
      const s = stats.get(r.field);
      if (n === null || !s || s.n < OUTLIER_MIN_SAMPLE || !(s.sd > 0)) continue;
      if (Math.abs(n - s.mean) / s.sd > (r.zscore ?? DEFAULT_OUTLIER_ZSCORE)) add(r);
    }
  }
  return flags;
}

/**
 * Duplicate signature of a record: sha256 of the project, the event date, the place and the answers to the configured
 * `duplicateKey` questions (text trimmed, case folded). Null when detection is not configured or an answer is missing.
 */
export function duplicateSignature(
  projectId: string | null,
  payload: Payload,
  duplicateKey: readonly string[],
  ctx: { eventDate: string | null; place: string | null },
): string | null {
  if (!projectId || !duplicateKey.length) return null;
  const values = duplicateKey.map((p) => getValue(payload, p));
  if (values.some((v) => !isAnswered(v))) return null;
  const norm = values.map((v) => (typeof v === "string" ? v.trim().toLowerCase() : v));
  return sha256(JSON.stringify([projectId, ctx.eventDate ?? "", ctx.place ?? "", ...norm]));
}

export interface QualityAssessment {
  completeness: number | null;
  delayHours: number | null;
  /** `incomplete` and the rule flags; `duplicate_suspected` is added once the duplicate lookup ran. */
  flags: string[];
  signature: string | null;
}

/** Everything but the duplicate lookup, which needs the transaction that stores the record. */
export function assessQuality(input: {
  cfg: NormalisationConfig;
  schema: DerivedSchema | null;
  payload: Payload;
  projectId: string | null;
  submittedAt: Date;
  time: { at: Date | null; date: string | null; flags: readonly string[] };
  place: string | null;
  stats?: ReadonlyMap<string, FieldStats>;
}): QualityAssessment {
  const { completeness } = completenessOf(input.payload, requiredFieldsOf(input.cfg, input.schema));
  const flags: string[] = [];
  if (completeness !== null && completeness < 1) flags.push(QUALITY_METRIC_FLAGS.incomplete);
  flags.push(...evaluateRules(input.payload, input.cfg.rules ?? [], input.stats));
  return {
    completeness,
    delayHours: delayHoursOf(input.submittedAt, input.time),
    flags,
    signature: duplicateSignature(input.projectId, input.payload, input.cfg.duplicateKey ?? [], { eventDate: input.time.date, place: input.place }),
  };
}

// ---- Database helpers -----------------------------------------------------------------------------------------

const STATS_TTL_MS = 10 * 60_000;
const STATS_WINDOW_DAYS = 365;
const STATS_SAMPLE = 5000;
const statsCache = new Map<string, { at: number; stats: FieldStats | null }>();

export function clearOutlierStatsCache(): void {
  statsCache.clear();
}

/**
 * Reference of the outlier rules of a form: mean and deviation of the numeric answers of the last STATS_SAMPLE usable
 * submissions of the last year (the question path is read as a flat payload key). Cached for a few minutes per process.
 */
export async function loadOutlierStats(db: Executor, formId: string, rules: readonly QualityRule[], now: Date): Promise<Map<string, FieldStats>> {
  const out = new Map<string, FieldStats>();
  const fields = [...new Set(rules.filter((r) => r.kind === "outlier").map((r) => r.field))];
  for (const field of fields) {
    const key = `${formId}|${field}`;
    const hit = statsCache.get(key);
    if (hit && now.getTime() - hit.at < STATS_TTL_MS) {
      if (hit.stats) out.set(field, hit.stats);
      continue;
    }
    const since = new Date(now.getTime() - STATS_WINDOW_DAYS * 86_400_000);
    // submitted_at bounds the scan to the partitions of the window.
    const r = await db.execute<{ n: number; mean: number | null; sd: number | null }>(sql`
      SELECT count(v)::int AS n, avg(v)::float8 AS mean, stddev_samp(v)::float8 AS sd FROM (
        SELECT CASE WHEN (s.payload ->> ${field}::text) ~ '^\\s*-?[0-9]+(\\.[0-9]+)?\\s*$' THEN (s.payload ->> ${field}::text)::numeric END AS v
        FROM submissions s
        WHERE s.form_id = ${formId}::uuid AND s.submitted_at >= ${since.toISOString()}::timestamptz
          AND s.superseded_by IS NULL AND s.kobo_deleted_at IS NULL AND s.payload ? ${field}::text
        ORDER BY s.submitted_at DESC LIMIT ${STATS_SAMPLE}) x`);
    const row = r.rows[0];
    const stats = row && row.mean !== null && row.sd !== null ? { n: Number(row.n), mean: Number(row.mean), sd: Number(row.sd) } : null;
    if (statsCache.size > 2000) statsCache.clear();
    statsCache.set(key, { at: now.getTime(), stats });
    if (stats) out.set(field, stats);
  }
  return out;
}

/**
 * Earliest usable submission with the same signature that is not a revision of the same KoBo submission (same form and
 * root uuid or KoBo `_id`), optionally only those before `before` in (submitted_at, id) order. Serialised per signature
 * by an advisory lock, so that two copies arriving together are not both taken for originals. Runs in the transaction
 * that stored the record's key (with its duplicate_key).
 */
export async function findDuplicate(
  tx: Executor,
  s: { signature: string; selfId: string; formId: string; rootUuid: string; koboId: number | null; before?: { at: Date; id: string } },
): Promise<string | null> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`mdp-duplicate:${s.signature}`}, 0))`);
  const sameSubmission = sql`k.form_id = ${s.formId}::uuid AND (k.root_uuid = ${s.rootUuid}::uuid ${s.koboId !== null ? sql`OR k.kobo_id = ${s.koboId}` : sql``})`;
  const r = await tx.execute<{ id: string }>(sql`
    SELECT k.id::text AS id FROM submission_keys k
    JOIN submissions s ON s.id = k.id AND s.submitted_at = k.submitted_at
    WHERE k.duplicate_key = ${s.signature} AND k.id <> ${s.selfId}::uuid
      AND NOT COALESCE(${sameSubmission}, false)
      AND s.superseded_by IS NULL AND s.kobo_deleted_at IS NULL
      ${s.before ? sql`AND (k.submitted_at, k.id) < (${s.before.at.toISOString()}::timestamptz, ${s.before.id}::uuid)` : sql``}
    ORDER BY k.submitted_at, k.id LIMIT 1`);
  return r.rows[0]?.id ?? null;
}
