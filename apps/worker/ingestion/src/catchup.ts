import { and, eq, isNotNull, sql, type SQL } from "drizzle-orm";
import { forms, noteSourceChange, recordAuditMany, type Db, type Executor, type FormRow } from "@mdp/db";
import { isOfflineAssetUid, type CatchUpJob, type ReconcileJob } from "@mdp/shared";
import { getConnectorRow, getKoboClient, loadKoboCredentials } from "./connector";
import { discoverForms, syncFormSchema } from "./forms";
import { logIngestion, recordFailure, recordSuccess } from "./failures";
import { extractKoboUuid, ingestSubmission, koboRecordId, koboValidationStatus, parseKoboTime, type IngestDeps } from "./ingest";
import { KoboClient, KoboError, type KoboSubmission } from "./kobo";
import { KOBO_PULL_EXPIRE_SECONDS } from "./queue";
import { pgArray } from "./text";

/**
 * Pulls from KoBo (R-KB-3b).
 *
 * Catch-up: re-reads submissions received after the form cursor minus an overlap and feeds them through the same
 * idempotent path as the webhook, so anything a failed delivery lost is recovered and everything already stored is a
 * harmless duplicate. Pages come sorted by `_submission_time` and the cursor is saved after every page that was stored
 * without error, so a large history is loaded over several runs: a run stops on its time budget and the next one resumes.
 *
 * Reconciliation (periodic, cheap): lists the `_id` / `_uuid` / `_validation_status` of a form to flag the submissions
 * deleted in KoBo (soft delete), refresh the validation status, and fetch the revisions KoBo holds but the platform does
 * not (edits, which keep `_submission_time` and are therefore invisible to the catch-up cursor).
 */

/** Overlap re-read on each incremental run: tolerates KoBo delivering late and clock differences. */
export const CATCHUP_OVERLAP_MS = 24 * 3600_000;
/** Re-read when resuming a full pass, so that submissions sharing the last saved timestamp are not skipped. */
export const RESUME_SLACK_MS = 1000;
/** Share of the queue expiry a run may use before it stops and leaves the rest to the next run. */
export const RUN_BUDGET_SHARE = 0.75;
export const DEFAULT_RUN_BUDGET_MS = Math.round(KOBO_PULL_EXPIRE_SECONDS * 1000 * RUN_BUDGET_SHARE);
/** Value of forms.catch_up_backfill_cursor for a full pass that has not saved a page yet. */
const BACKFILL_START = new Date(0);

/** Page size of the reconciliation listing; only four small fields are requested per submission. */
export const RECONCILE_PAGE_SIZE = 5000;
export const RECONCILE_FIELDS = ["_id", "_uuid", "_submission_time", "_validation_status"] as const;
/** Missing revisions fetched per form and run (the rest follows at the next run), and per request. */
export const RECONCILE_FETCH_LIMIT = 2000;
const RECONCILE_FETCH_CHUNK = 100;
/**
 * Safety net: a listing that would flag more than this share of the live rows (and more than the floor) as deleted is
 * not applied. It is what a token restricted to part of the submissions would produce; an administrator checks it.
 */
export const RECONCILE_MAX_DELETE_SHARE = 0.5;
const RECONCILE_MAX_DELETE_FLOOR = 20;

// ---- Error scope ---------------------------------------------------------------------------------------------------

/** 403 / 404 on one asset: that form is refused or gone, while the token and the other forms are fine. */
export function isFormScopedKoboError(err: unknown): boolean {
  if (!(err instanceof KoboError)) return false;
  const code: string = err.code;
  return code === "forbidden" || code === "not_found" || err.status === 403 || err.status === 404;
}

/** Errors that concern the whole connector: token refused (401), KoBo unreachable or failing, URL refused by the outbound guard. */
export function isConnectorKoboError(err: unknown): err is KoboError {
  return err instanceof KoboError && !isFormScopedKoboError(err) && (err.code === "unauthorized" || err.code === "network" || err.code === "server_error" || err.code === "refused");
}

/** Waiting time after n consecutive failures: 1 min, doubling, capped at 1 h. */
export function backoffMinutes(failures: number): number {
  return failures <= 0 ? 0 : Math.min(60, 2 ** Math.min(failures - 1, 6));
}

/** A form whose last KoBo read failed waits for its own backoff before a scheduled run tries it again. */
export function inFormBackoff(form: Pick<FormRow, "catchUpFailedAt" | "consecutiveFailures">, now: Date): boolean {
  if (!form.catchUpFailedAt || form.consecutiveFailures <= 0) return false;
  return new Date(form.catchUpFailedAt).getTime() > now.getTime() - backoffMinutes(form.consecutiveFailures) * 60_000;
}

// ---- Shared ingestion of a page --------------------------------------------------------------------------------------

export interface PullCounts {
  fetched: number;
  inserted: number;
  duplicates: number;
  /** Infrastructure failures: retried by the next run (the cursor does not move past them). */
  failed: number;
  /** Payloads that can never be stored (no valid uuid): journaled, not retried. */
  rejected: number;
  /** Earlier revisions superseded by an edit found in this run. */
  superseded: number;
}
const zeroCounts = (): PullCounts => ({ fetched: 0, inserted: 0, duplicates: 0, failed: 0, rejected: 0, superseded: 0 });

/**
 * Stores one page. Submissions already known are recognised with one query for the whole page, so that the overlap
 * and resumed passes cost one round trip per page instead of one per submission.
 */
async function ingestPage(deps: IngestDeps, kobo: KoboClient, form: FormRow, countryId: string, page: KoboSubmission[], counts: PullCounts): Promise<{ failed: number; maxSubmittedAt: Date | null }> {
  const uuids = [...new Set(page.map((p) => extractKoboUuid(p)).filter((u): u is string => !!u))];
  const known = new Set<string>();
  if (uuids.length) {
    const r = await deps.db.execute<{ kobo_uuid: string }>(sql`SELECT kobo_uuid::text AS kobo_uuid FROM submission_keys WHERE kobo_uuid = ANY(${pgArray(uuids)}::uuid[])`);
    for (const row of r.rows) known.add(row.kobo_uuid);
  }
  let failed = 0;
  let maxSubmittedAt: Date | null = null;
  for (const payload of page) {
    counts.fetched++;
    const t = parseKoboTime(payload._submission_time);
    if (t && (!maxSubmittedAt || t > maxSubmittedAt)) maxSubmittedAt = t;
    const uuid = extractKoboUuid(payload);
    if (uuid && known.has(uuid)) {
      counts.duplicates++;
      continue;
    }
    try {
      const r = await ingestSubmission(deps, { countryId, payload, assetUid: form.assetUid, receivedAt: new Date().toISOString(), source: "catchup" }, { form, koboClient: kobo });
      if (r.status === "inserted") {
        counts.inserted++;
        counts.superseded += r.superseded?.length ?? 0;
      } else if (r.status === "duplicate") counts.duplicates++;
      else counts.rejected++;
    } catch {
      counts.failed++;
      failed++;
    }
  }
  return { failed, maxSubmittedAt };
}

// ---- Catch-up --------------------------------------------------------------------------------------------------------

export interface FormCatchUpResult extends PullCounts {
  formId: string;
  assetUid: string;
  /** incremental: cursor minus the overlap; full: from the first submission; resume: continues an interrupted full pass. */
  pass?: "incremental" | "full" | "resume";
  pages?: number;
  /** false when the run stopped on its time budget; the next run resumes from the saved cursor. */
  complete?: boolean;
  /** `offline`: form imported from an XLSForm and not attached to a KoBo asset yet (ADR-0023): nothing to read. */
  skipped?: "backoff" | "time_budget" | "offline";
  error?: string;
}
export interface CatchUpResult {
  forms: FormCatchUpResult[];
  skipped?: "not_configured";
}

const emptyFormResult = (form: FormRow): FormCatchUpResult => ({ formId: form.id, assetUid: form.assetUid, ...zeroCounts() });

export async function catchUpForm(
  deps: IngestDeps,
  kobo: KoboClient,
  form: FormRow,
  mode: "incremental" | "full",
  countryId: string,
  opts: { deadline?: number } = {},
): Promise<FormCatchUpResult> {
  const { db } = deps;
  const result: FormCatchUpResult = { ...emptyFormResult(form), pages: 0 };
  let since: Date | null = null;
  try {
    await syncFormSchema(db, kobo, form);
    const [fresh] = await db.select().from(forms).where(eq(forms.id, form.id));
    const current = fresh ?? form;
    if (current.catchUpBackfillCursor) {
      // An interrupted full pass is resumed (also when a new full pass is requested: it has the same goal).
      result.pass = "resume";
      const at = new Date(current.catchUpBackfillCursor).getTime();
      since = at <= BACKFILL_START.getTime() ? null : new Date(at - RESUME_SLACK_MS);
    } else if (mode === "full" || !current.catchUpCursor) {
      result.pass = "full";
      await db.execute(sql`UPDATE forms SET catch_up_backfill_cursor = ${BACKFILL_START} WHERE id = ${form.id}`);
    } else {
      result.pass = "incremental";
      since = new Date(new Date(current.catchUpCursor).getTime() - CATCHUP_OVERLAP_MS);
    }

    // After a page with a failure the cursors stay where they are, so that the next run reads that page again.
    let blocked = false;
    let stopped = false;
    for await (const page of kobo.submissionPages(form.assetUid, { since })) {
      result.pages = (result.pages ?? 0) + 1;
      const r = await ingestPage(deps, kobo, current, countryId, page, result);
      if (r.failed > 0) blocked = true;
      if (!blocked && r.maxSubmittedAt) {
        await db.execute(sql`UPDATE forms SET catch_up_cursor = GREATEST(COALESCE(catch_up_cursor, ${r.maxSubmittedAt}), ${r.maxSubmittedAt}),
          catch_up_backfill_cursor = CASE WHEN catch_up_backfill_cursor IS NULL THEN NULL ELSE GREATEST(catch_up_backfill_cursor, ${r.maxSubmittedAt}) END
          WHERE id = ${form.id}`);
      }
      if (opts.deadline !== undefined && Date.now() >= opts.deadline) {
        stopped = true;
        break;
      }
    }
    result.complete = !stopped;
    // KoBo answered: the per-form backoff is over. A full pass is finished only when every page went through.
    await db.execute(sql`UPDATE forms SET last_catchup_at = now(), catch_up_failed_at = NULL
      ${!stopped && !blocked ? sql`, catch_up_backfill_cursor = NULL` : sql``} WHERE id = ${form.id}`);
    const details = { ...result, mode, since };
    if (result.failed > 0) {
      result.error = `${result.failed} submission(s) could not be stored`;
      await logIngestion(db, { countryId, formId: form.id, source: "catchup", result: "failure", error: result.error, errorCode: "partial", details });
      await recordFailure(db, deps.alert, { countryId, formId: form.id, error: result.error });
    } else {
      await logIngestion(db, { countryId, formId: form.id, source: "catchup", result: "success", details });
      await recordSuccess(db, { countryId, formId: form.id });
    }
  } catch (err) {
    if (isConnectorKoboError(err)) throw err;
    await recordFormPullFailure(deps, countryId, form, err, { kind: "catchup", mode, since }, result);
  }
  return result;
}

/** A failure confined to one form: form-level error, streak and backoff; the other forms carry on. */
async function recordFormPullFailure(deps: IngestDeps, countryId: string, form: FormRow, err: unknown, details: Record<string, unknown>, result: { error?: string }): Promise<void> {
  const { db } = deps;
  result.error = err instanceof KoboError && isFormScopedKoboError(err)
    ? `KoBo refused or no longer serves this form (HTTP ${err.status ?? "?"}): ${err.message}`
    : (err as Error).message;
  // Starts the per-form backoff of scheduled runs (also for a database error: retrying every minute would not help).
  await db.execute(sql`UPDATE forms SET catch_up_failed_at = now() WHERE id = ${form.id}`);
  await logIngestion(db, {
    countryId, formId: form.id, source: "catchup", result: "failure", error: result.error,
    errorCode: err instanceof KoboError ? err.code : "catchup_error", details: { ...details, status: err instanceof KoboError ? (err.status ?? null) : null },
  });
  await recordFailure(db, deps.alert, { countryId, formId: form.id, error: result.error });
}

/** KoBo unreachable or token refused: connector-level status and streak (the caller rethrows). */
async function recordConnectorFailure(deps: IngestDeps, countryId: string, err: unknown): Promise<KoboError> {
  const { db } = deps;
  const e = err instanceof KoboError ? err : new KoboError("network", (err as Error).message);
  // Only a refused token (401) makes the connector "unauthorized"; a 403 concerns one form and never reaches here.
  const status = e.code === "unauthorized" && e.status !== 403 ? "unauthorized" : "error";
  await db.execute(sql`INSERT INTO kobo_connectors (country_id, auth_status, last_error, last_checked_at) VALUES (${countryId}, ${status}, ${e.message}, now())
    ON CONFLICT (country_id) DO UPDATE SET auth_status = EXCLUDED.auth_status, last_error = EXCLUDED.last_error, last_checked_at = now()`);
  await logIngestion(db, { countryId, source: "catchup", result: "failure", error: e.message, errorCode: e.code });
  await recordFailure(db, deps.alert, { countryId, error: e.message });
  return e;
}

/** True when a scheduled run may use the connector: real credentials and a token verified at least once. */
async function schedulable(db: Db, countryId: string): Promise<boolean> {
  const row = await getConnectorRow(db, countryId);
  if (!row || (row.authStatus !== "ok" && row.authStatus !== "error")) return false;
  return (await loadKoboCredentials(db, countryId)) !== null;
}

/** Forms not served for the longest time first, so that a time budget shared by several forms is fair. */
function leastRecentlyServed(rows: FormRow[], at: (f: FormRow) => Date | null): FormRow[] {
  const t = (f: FormRow) => {
    const d = at(f);
    return d ? new Date(d).getTime() : -Infinity;
  };
  return [...rows].sort((a, b) => t(a) - t(b));
}

const runDeadline = (budgetMs: number | null | undefined) => Date.now() + (budgetMs ?? DEFAULT_RUN_BUDGET_MS);

/** Runs the catch-up for one form or for every mapped form of the country. */
export async function runCatchUp(deps: IngestDeps, job: CatchUpJob): Promise<CatchUpResult> {
  const { db } = deps;
  // Scheduled runs (no requester) never touch an unconfigured or refused connector: no network call, no journal, no alert.
  if (!job.requestedBy && !(await schedulable(db, job.countryId))) return { forms: [], skipped: "not_configured" };
  const kobo = await (deps.kobo ?? (() => getKoboClient(db, job.countryId)))();
  if (!kobo) return { forms: [], skipped: "not_configured" };
  const result: CatchUpResult = { forms: [] };
  const now = (deps.now ?? (() => new Date()))();
  const deadline = runDeadline(job.timeBudgetMs);
  try {
    let targets: FormRow[];
    if (job.formId) {
      targets = await db.select().from(forms).where(and(eq(forms.id, job.formId), eq(forms.countryId, job.countryId)));
    } else {
      await discoverForms(db, kobo, job.countryId);
      targets = await db.select().from(forms).where(and(eq(forms.countryId, job.countryId), isNotNull(forms.projectId)));
    }
    for (const form of leastRecentlyServed(targets, (f) => f.lastCatchupAt)) {
      // At least one form is served per run; the others wait for the next run once the budget is spent.
      if (result.forms.some((f) => !f.skipped) && Date.now() >= deadline) {
        result.forms.push({ ...emptyFormResult(form), skipped: "time_budget" });
        continue;
      }
      if (isOfflineAssetUid(form.assetUid)) {
        result.forms.push({ ...emptyFormResult(form), skipped: "offline" });
        continue;
      }
      if (!job.requestedBy && inFormBackoff(form, now)) {
        result.forms.push({ ...emptyFormResult(form), skipped: "backoff" });
        continue;
      }
      result.forms.push(await catchUpForm(deps, kobo, form, job.mode, job.countryId, { deadline }));
    }
    await db.execute(sql`INSERT INTO kobo_connectors (country_id, last_catchup_at, auth_status) VALUES (${job.countryId}, now(), 'ok')
      ON CONFLICT (country_id) DO UPDATE SET last_catchup_at = now(), auth_status = 'ok', last_error = NULL`);
    await recordSuccess(db, { countryId: job.countryId });
  } catch (err) {
    // KoBo unreachable or token refused: connector-level streak; the next scheduled run waits for the backoff.
    throw await recordConnectorFailure(deps, job.countryId, err);
  }
  return result;
}

/**
 * Countries whose connector is due for a scheduled catch-up: verified token, interval elapsed (or a full pass to resume
 * on a form that is not failing), failure backoff elapsed.
 */
export async function dueCatchUps(db: Db, now: Date = new Date()): Promise<string[]> {
  const rows = await db.execute<{ country_id: string; auth_status: string; consecutive_failures: number; last_catchup_at: Date | null; last_checked_at: Date | null; catch_up_interval_min: number }>(
    sql`SELECT country_id, auth_status, consecutive_failures, last_catchup_at, last_checked_at, catch_up_interval_min FROM kobo_connectors`,
  );
  const due: string[] = [];
  for (const r of rows.rows) {
    if (r.auth_status !== "ok" && r.auth_status !== "error") continue;
    if (!(await loadKoboCredentials(db, r.country_id))) continue;
    if (r.last_catchup_at && new Date(r.last_catchup_at).getTime() > now.getTime() - r.catch_up_interval_min * 60_000) {
      const resume = await db.execute(sql`SELECT 1 FROM forms WHERE country_id = ${r.country_id} AND project_id IS NOT NULL
        AND catch_up_backfill_cursor IS NOT NULL AND consecutive_failures = 0 LIMIT 1`);
      if (!resume.rows.length) continue;
    }
    const wait = backoffMinutes(Number(r.consecutive_failures));
    if (wait > 0 && r.last_checked_at && new Date(r.last_checked_at).getTime() > now.getTime() - wait * 60_000) continue;
    due.push(r.country_id);
  }
  return due;
}

// ---- Filtered KoBo reads ---------------------------------------------------------------------------------------------

interface KoboTransport {
  url(pathAndQuery: string): URL;
  getJson<T>(url: URL): Promise<T>;
  sameServer(u: string): URL;
}

/**
 * The transport of KoboClient (token header, timeout, error mapping, same-server rule for `next` links). KoboClient only
 * exposes the `_submission_time` cursor; until it offers filtered reads (`query`, `fields`, `sort`) this reuses its
 * private transport, and fails closed if it is not there.
 */
function transportOf(kobo: KoboClient): KoboTransport {
  const t = kobo as unknown as Partial<KoboTransport>;
  if (typeof t.url !== "function" || typeof t.getJson !== "function" || typeof t.sameServer !== "function") {
    throw new KoboError("not_configured", "The KoBo client cannot run filtered queries");
  }
  return { url: t.url.bind(kobo), getJson: t.getJson.bind(kobo) as KoboTransport["getJson"], sameServer: t.sameServer.bind(kobo) };
}

/** Pages of `/api/v2/assets/<uid>/data/` with an optional Mongo-style `query`, a `fields` projection and a `sort`. */
export async function* koboDataPages(
  kobo: KoboClient,
  assetUid: string,
  params: { query?: Record<string, unknown>; fields?: readonly string[]; sort?: Record<string, 1 | -1>; limit: number },
): AsyncGenerator<{ count: number | null; results: KoboSubmission[] }> {
  const t = transportOf(kobo);
  const q = new URLSearchParams({ format: "json", limit: String(params.limit) });
  if (params.sort) q.set("sort", JSON.stringify(params.sort));
  if (params.fields) q.set("fields", JSON.stringify(params.fields));
  if (params.query) q.set("query", JSON.stringify(params.query));
  let url: URL | null = t.url(`api/v2/assets/${encodeURIComponent(assetUid)}/data/?${q.toString()}`);
  for (let guard = 0; url && guard < 100_000; guard++) {
    const page: { count?: number; next?: string | null; results?: KoboSubmission[] } = await t.getJson(url);
    yield { count: typeof page.count === "number" ? page.count : null, results: page.results ?? [] };
    url = page.next ? t.sameServer(page.next) : null;
  }
}

// ---- Reconciliation --------------------------------------------------------------------------------------------------

export interface FormReconcileResult extends PullCounts {
  formId: string;
  assetUid: string;
  /** Submissions listed by KoBo. */
  listed: number;
  deleted: number;
  restored: number;
  validationUpdated: number;
  /** Revisions KoBo holds that were not stored (edits, losses older than the cursor); up to RECONCILE_FETCH_LIMIT are fetched per run. */
  missing: number;
  skipped?: "backoff" | "time_budget" | "not_caught_up" | "offline";
  error?: string;
}
export interface ReconcileResult {
  forms: FormReconcileResult[];
  skipped?: "not_configured";
}

const emptyReconcile = (form: FormRow): FormReconcileResult => ({
  formId: form.id, assetUid: form.assetUid, listed: 0, deleted: 0, restored: 0, validationUpdated: 0, missing: 0, ...zeroCounts(),
});

type RowRef = { id: string; submitted_at: Date; kobo_uuid?: string };

/** UPDATE of known rows; submitted_at = ANY(...) lets the planner prune the monthly partitions. Returns the ids changed. */
async function updateRows(db: Executor, rows: RowRef[], set: SQL, only: SQL = sql`true`): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < rows.length; i += 1000) {
    const chunk = rows.slice(i, i + 1000);
    const times = [...new Set(chunk.map((r) => new Date(r.submitted_at).toISOString()))];
    const r = await db.execute<{ id: string }>(sql`UPDATE submissions SET ${set}
      WHERE submitted_at = ANY(${pgArray(times)}::timestamptz[]) AND id = ANY(${pgArray(chunk.map((c) => c.id))}::uuid[]) AND ${only} RETURNING id`);
    ids.push(...r.rows.map((x) => String(x.id)));
  }
  return ids;
}

/**
 * Soft deletion or restoration of submissions KoBo no longer lists (or lists again), in one transaction with its audit
 * events (`submission.deleted_in_kobo` / `submission.restored_in_kobo`, one per submission) and the reopening of the
 * validated or published batches whose composition changes (ADR-0019). Returns the number of rows changed.
 */
async function applyKoboLifecycle(db: Db, form: FormRow, countryId: string, rows: RowRef[], change: "deleted" | "restored"): Promise<number> {
  if (!rows.length) return 0;
  return db.transaction(async (tx) => {
    const deleted = change === "deleted";
    const ids = deleted
      ? await updateRows(tx, rows, sql`kobo_deleted_at = now(), lifecycle_changed_at = now()`, sql`kobo_deleted_at IS NULL`)
      : await updateRows(tx, rows, sql`kobo_deleted_at = NULL, lifecycle_changed_at = now()`, sql`kobo_deleted_at IS NOT NULL`);
    if (!ids.length) return 0;
    const uuidOf = new Map(rows.map((r) => [r.id, r.kobo_uuid ?? null]));
    await recordAuditMany(
      tx,
      ids.map((id) => ({
        actor: null,
        countryId,
        projectId: form.projectId,
        action: deleted ? "submission.deleted_in_kobo" : "submission.restored_in_kobo",
        entityType: "submission",
        entityId: id,
        previous: { deletedInKobo: !deleted },
        next: { deletedInKobo: deleted, formId: form.id, koboUuid: uuidOf.get(id) ?? null, source: "reconcile" },
      })),
    );
    await noteSourceChange(tx, { submissionIds: ids, kind: deleted ? "kobo_deletion" : "kobo_restoration" });
    return ids.length;
  });
}

/** Due when the first catch-up pass is complete and the interval since the last reconciliation has elapsed. */
export function isReconcileDue(form: Pick<FormRow, "catchUpCursor" | "catchUpBackfillCursor" | "lastReconciledAt">, intervalMin: number, now: Date): boolean {
  if (!form.catchUpCursor || form.catchUpBackfillCursor) return false;
  return !form.lastReconciledAt || new Date(form.lastReconciledAt).getTime() <= now.getTime() - intervalMin * 60_000;
}

export async function reconcileForm(deps: IngestDeps, kobo: KoboClient, form: FormRow, countryId: string, opts: { deadline?: number } = {}): Promise<FormReconcileResult> {
  const { db } = deps;
  const result = emptyReconcile(form);
  try {
    const startedAt = new Date((await db.execute<{ t: Date }>(sql`SELECT now() AS t`)).rows[0]!.t);

    // 1. What KoBo holds, four small fields per submission.
    const remote = new Map<string, { koboId: number | null; status: string | null; submittedAt: Date | null }>();
    const remoteIds = new Set<number>();
    let announced: number | null = null;
    for await (const page of koboDataPages(kobo, form.assetUid, { fields: RECONCILE_FIELDS, sort: { _id: 1 }, limit: RECONCILE_PAGE_SIZE })) {
      if (announced === null) announced = page.count;
      for (const r of page.results) {
        const uuid = extractKoboUuid(r);
        if (!uuid) continue;
        const koboId = koboRecordId(r);
        remote.set(uuid, { koboId, status: koboValidationStatus(r), submittedAt: parseKoboTime(r._submission_time) });
        if (koboId !== null) remoteIds.add(koboId);
      }
    }
    // Fewer records than announced: some moved while paging (a deletion shifts the offsets), and flagging from an
    // incomplete listing would hide live records. The next reconciliation tries again.
    if (announced !== null && remote.size < announced) {
      throw new KoboError("bad_response", `KoBo listed ${remote.size} of ${announced} submissions; reconciliation postponed`);
    }
    result.listed = remote.size;

    // 2. What the platform holds for this form.
    const local = await db.execute<{ id: string; submitted_at: Date; kobo_uuid: string; kobo_id: string | null; validation_status: string | null; kobo_deleted_at: Date | null; superseded_by: string | null; ingested_at: Date }>(
      sql`SELECT id, submitted_at, kobo_uuid::text AS kobo_uuid, kobo_id::text AS kobo_id, validation_status, kobo_deleted_at, superseded_by, ingested_at
          FROM submissions WHERE form_id = ${form.id}`,
    );
    const knownUuids = new Set<string>();
    const localIds = new Set<number>();
    const toDelete: RowRef[] = [];
    const toRestore: RowRef[] = [];
    const statusChanges = new Map<string, { status: string | null; rows: RowRef[] }>();
    let live = 0;
    for (const r of local.rows) {
      knownUuids.add(r.kobo_uuid);
      const koboId = r.kobo_id === null ? null : Number(r.kobo_id);
      if (koboId !== null) localIds.add(koboId);
      if (r.superseded_by) continue;
      const listed = remote.get(r.kobo_uuid);
      // Listed under its uuid, or under its _id with a newer uuid (an edit fetched below): either way not deleted.
      const present = !!listed || (koboId !== null && remoteIds.has(koboId));
      if (!present) {
        if (!r.kobo_deleted_at) {
          live++;
          // Rows that arrived after the listing started may simply be missing from it.
          if (new Date(r.ingested_at) < startedAt && new Date(r.submitted_at) < startedAt) toDelete.push(r);
        }
        continue;
      }
      live++;
      if (r.kobo_deleted_at) toRestore.push(r);
      if (listed && listed.status !== r.validation_status) {
        const k = listed.status ?? "";
        const group = statusChanges.get(k) ?? { status: listed.status, rows: [] };
        group.rows.push(r);
        statusChanges.set(k, group);
      }
    }

    // 3. Soft deletes, with a safety net against a partial listing.
    let suspicious: string | null = null;
    if (toDelete.length > RECONCILE_MAX_DELETE_FLOOR && toDelete.length > live * RECONCILE_MAX_DELETE_SHARE) {
      suspicious = `KoBo no longer lists ${toDelete.length} of ${live} submissions; nothing was flagged as deleted, check the token permissions`;
    } else {
      result.deleted = await applyKoboLifecycle(db, form, countryId, toDelete, "deleted");
    }
    result.restored = await applyKoboLifecycle(db, form, countryId, toRestore, "restored");
    for (const { status, rows } of statusChanges.values()) result.validationUpdated += (await updateRows(db, rows, sql`validation_status = ${status}`)).length;

    // 4. Revisions KoBo holds that are not stored: an edit (known _id, new _uuid) at any age, or a submission older
    //    than the catch-up cursor (newer ones are the catch-up's job).
    const cursor = form.catchUpCursor ? new Date(form.catchUpCursor).getTime() : null;
    const missing = [...remote.entries()]
      .filter(([uuid, r]) => !knownUuids.has(uuid) && ((r.koboId !== null && localIds.has(r.koboId)) || (cursor !== null && r.submittedAt !== null && r.submittedAt.getTime() <= cursor)))
      .map(([uuid]) => uuid);
    result.missing = missing.length;
    const fetchNow = missing.slice(0, RECONCILE_FETCH_LIMIT);
    for (let i = 0; i < fetchNow.length; i += RECONCILE_FETCH_CHUNK) {
      const chunk = fetchNow.slice(i, i + RECONCILE_FETCH_CHUNK);
      for await (const page of koboDataPages(kobo, form.assetUid, { query: { _uuid: { $in: chunk } }, sort: { _id: 1 }, limit: RECONCILE_FETCH_CHUNK })) {
        await ingestPage(deps, kobo, form, countryId, page.results, result);
      }
      if (opts.deadline !== undefined && Date.now() >= opts.deadline) break;
    }

    await db.execute(sql`UPDATE forms SET last_reconciled_at = now(), catch_up_failed_at = NULL WHERE id = ${form.id}`);
    const details = { kind: "reconcile", ...result };
    if (suspicious || result.failed > 0) {
      result.error = suspicious ?? `${result.failed} submission(s) could not be stored`;
      await logIngestion(db, { countryId, formId: form.id, source: "catchup", result: "failure", error: result.error, errorCode: suspicious ? "reconcile_mass_deletion" : "partial", details });
      await recordFailure(db, deps.alert, { countryId, formId: form.id, error: result.error });
    } else {
      await logIngestion(db, { countryId, formId: form.id, source: "catchup", result: "success", details });
      await recordSuccess(db, { countryId, formId: form.id });
    }
  } catch (err) {
    if (isConnectorKoboError(err)) throw err;
    await recordFormPullFailure(deps, countryId, form, err, { kind: "reconcile" }, result);
  }
  return result;
}

/** Reconciles one form (any time) or every mapped form that is due. */
export async function runReconcile(deps: IngestDeps, job: ReconcileJob): Promise<ReconcileResult> {
  const { db } = deps;
  if (!job.requestedBy && !(await schedulable(db, job.countryId))) return { forms: [], skipped: "not_configured" };
  const kobo = await (deps.kobo ?? (() => getKoboClient(db, job.countryId)))();
  if (!kobo) return { forms: [], skipped: "not_configured" };
  const now = (deps.now ?? (() => new Date()))();
  const deadline = runDeadline(job.timeBudgetMs);
  const interval = (await getConnectorRow(db, job.countryId))?.reconcileIntervalMin ?? 1440;
  const result: ReconcileResult = { forms: [] };
  try {
    const targets = job.formId
      ? await db.select().from(forms).where(and(eq(forms.id, job.formId), eq(forms.countryId, job.countryId)))
      : (await db.select().from(forms).where(and(eq(forms.countryId, job.countryId), isNotNull(forms.projectId)))).filter((f) => isReconcileDue(f, interval, now));
    for (const form of leastRecentlyServed(targets, (f) => f.lastReconciledAt)) {
      if (isOfflineAssetUid(form.assetUid)) {
        result.forms.push({ ...emptyReconcile(form), skipped: "offline" });
        continue;
      }
      if (!form.catchUpCursor || form.catchUpBackfillCursor) {
        // Before the first full pass is complete, every stored submission would look "missing".
        result.forms.push({ ...emptyReconcile(form), skipped: "not_caught_up" });
        continue;
      }
      if (result.forms.some((f) => !f.skipped) && Date.now() >= deadline) {
        result.forms.push({ ...emptyReconcile(form), skipped: "time_budget" });
        continue;
      }
      if (!job.requestedBy && inFormBackoff(form, now)) {
        result.forms.push({ ...emptyReconcile(form), skipped: "backoff" });
        continue;
      }
      result.forms.push(await reconcileForm(deps, kobo, form, job.countryId, { deadline }));
    }
  } catch (err) {
    throw await recordConnectorFailure(deps, job.countryId, err);
  }
  return result;
}

/** Countries with at least one mapped form due for reconciliation (same connector rules as the catch-up). */
export async function dueReconciliations(db: Db, now: Date = new Date()): Promise<string[]> {
  const rows = await db.execute<{ country_id: string; auth_status: string; consecutive_failures: number; last_checked_at: Date | null; reconcile_interval_min: number }>(
    sql`SELECT country_id, auth_status, consecutive_failures, last_checked_at, reconcile_interval_min FROM kobo_connectors`,
  );
  const due: string[] = [];
  for (const r of rows.rows) {
    if (r.auth_status !== "ok" && r.auth_status !== "error") continue;
    if (!(await loadKoboCredentials(db, r.country_id))) continue;
    const wait = backoffMinutes(Number(r.consecutive_failures));
    if (wait > 0 && r.last_checked_at && new Date(r.last_checked_at).getTime() > now.getTime() - wait * 60_000) continue;
    const mapped = await db.select().from(forms).where(and(eq(forms.countryId, r.country_id), isNotNull(forms.projectId)));
    if (mapped.some((f) => isReconcileDue(f, Number(r.reconcile_interval_min), now) && !inFormBackoff(f, now))) due.push(r.country_id);
  }
  return due;
}
