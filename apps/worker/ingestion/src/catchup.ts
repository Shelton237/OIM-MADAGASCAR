import { and, eq, isNotNull, sql } from "drizzle-orm";
import { forms, type Db, type FormRow } from "@mdp/db";
import type { CatchUpJob } from "@mdp/shared";
import { getConnectorRow, getKoboClient, loadKoboCredentials } from "./connector";
import { discoverForms, syncFormSchema } from "./forms";
import { logIngestion, recordFailure, recordSuccess } from "./failures";
import { ingestSubmission, type IngestDeps } from "./ingest";
import { KoboClient, KoboError } from "./kobo";

/**
 * Scheduled reconciliation pull (R-KB-3b). It re-reads submissions received after the form cursor minus an overlap and
 * feeds them through the same idempotent path as the webhook, so anything a failed delivery lost is recovered and
 * everything already stored is a harmless duplicate.
 */

/** Overlap re-read on each incremental run: tolerates KoBo delivering late and clock differences. */
export const CATCHUP_OVERLAP_MS = 24 * 3600_000;

export interface FormCatchUpResult {
  formId: string;
  assetUid: string;
  fetched: number;
  inserted: number;
  duplicates: number;
  failed: number;
  error?: string;
}
export interface CatchUpResult {
  forms: FormCatchUpResult[];
  skipped?: "not_configured";
}

export async function catchUpForm(deps: IngestDeps, kobo: KoboClient, form: FormRow, mode: "incremental" | "full", countryId: string): Promise<FormCatchUpResult> {
  const result: FormCatchUpResult = { formId: form.id, assetUid: form.assetUid, fetched: 0, inserted: 0, duplicates: 0, failed: 0 };
  const since = mode === "full" || !form.catchUpCursor ? null : new Date(form.catchUpCursor.getTime() - CATCHUP_OVERLAP_MS);
  let maxSeen: Date | null = null;
  try {
    await syncFormSchema(deps.db, kobo, form);
    const [fresh] = await deps.db.select().from(forms).where(eq(forms.id, form.id));
    for await (const page of kobo.submissionPages(form.assetUid, { since })) {
      for (const payload of page) {
        result.fetched++;
        try {
          const r = await ingestSubmission(deps, { countryId, payload, assetUid: form.assetUid, receivedAt: new Date().toISOString(), source: "catchup" }, { form: fresh ?? form, koboClient: kobo });
          if (r.status === "inserted") result.inserted++;
          else if (r.status === "duplicate") result.duplicates++;
          else result.failed++;
        } catch {
          result.failed++;
        }
        const t = typeof payload._submission_time === "string" ? new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(payload._submission_time) ? payload._submission_time : `${payload._submission_time}Z`) : null;
        if (t && !Number.isNaN(t.getTime()) && (!maxSeen || t > maxSeen)) maxSeen = t;
      }
    }
    // The cursor only moves when the whole run went through, so a failed submission is retried by the next run.
    if (result.failed === 0 && maxSeen) {
      await deps.db.execute(sql`UPDATE forms SET catch_up_cursor = GREATEST(COALESCE(catch_up_cursor, ${maxSeen}), ${maxSeen}), last_catchup_at = now() WHERE id = ${form.id}`);
    } else {
      await deps.db.execute(sql`UPDATE forms SET last_catchup_at = now() WHERE id = ${form.id}`);
    }
    if (result.failed > 0) {
      result.error = `${result.failed} submission(s) could not be stored`;
      await logIngestion(deps.db, { countryId, formId: form.id, source: "catchup", result: "failure", error: result.error, errorCode: "partial", details: { ...result, mode } });
      await recordFailure(deps.db, deps.alert, { countryId, formId: form.id, error: result.error });
    } else {
      await logIngestion(deps.db, { countryId, formId: form.id, source: "catchup", result: "success", details: { ...result, mode, since } });
      await recordSuccess(deps.db, { countryId, formId: form.id });
    }
  } catch (err) {
    if (err instanceof KoboError && (err.code === "unauthorized" || err.code === "network" || err.code === "server_error")) throw err;
    result.error = (err as Error).message;
    await logIngestion(deps.db, { countryId, formId: form.id, source: "catchup", result: "failure", error: result.error, errorCode: "catchup_error", details: { mode } });
    await recordFailure(deps.db, deps.alert, { countryId, formId: form.id, error: result.error });
  }
  return result;
}

/** Waiting time after n consecutive failures: 1 min, doubling, capped at 1 h. */
export function backoffMinutes(failures: number): number {
  return failures <= 0 ? 0 : Math.min(60, 2 ** Math.min(failures - 1, 6));
}

/** True when a scheduled run may use the connector: real credentials and a token verified at least once. */
async function schedulable(db: Db, countryId: string): Promise<boolean> {
  const row = await getConnectorRow(db, countryId);
  if (!row || (row.authStatus !== "ok" && row.authStatus !== "error")) return false;
  return (await loadKoboCredentials(db, countryId)) !== null;
}

/** Runs the reconciliation for one form or for every mapped form of the country. */
export async function runCatchUp(deps: IngestDeps, job: CatchUpJob): Promise<CatchUpResult> {
  const { db } = deps;
  // Scheduled runs (no requester) never touch an unconfigured or refused connector: no network call, no journal, no alert.
  if (!job.requestedBy && !(await schedulable(db, job.countryId))) return { forms: [], skipped: "not_configured" };
  const kobo = await (deps.kobo ?? (() => getKoboClient(db, job.countryId)))();
  if (!kobo) return { forms: [], skipped: "not_configured" };
  const result: CatchUpResult = { forms: [] };
  try {
    let targets: FormRow[];
    if (job.formId) {
      targets = await db.select().from(forms).where(and(eq(forms.id, job.formId), eq(forms.countryId, job.countryId)));
    } else {
      await discoverForms(db, kobo, job.countryId);
      targets = await db.select().from(forms).where(and(eq(forms.countryId, job.countryId), isNotNull(forms.projectId)));
    }
    for (const form of targets) result.forms.push(await catchUpForm(deps, kobo, form, job.mode, job.countryId));
    await db.execute(sql`INSERT INTO kobo_connectors (country_id, last_catchup_at, auth_status) VALUES (${job.countryId}, now(), 'ok')
      ON CONFLICT (country_id) DO UPDATE SET last_catchup_at = now(), auth_status = 'ok', last_error = NULL`);
    await recordSuccess(db, { countryId: job.countryId });
  } catch (err) {
    // KoBo unreachable or token refused: connector-level streak, and the job is retried by the queue.
    const e = err instanceof KoboError ? err : new KoboError("network", (err as Error).message);
    await db.execute(sql`INSERT INTO kobo_connectors (country_id, auth_status, last_error, last_checked_at) VALUES (${job.countryId}, ${e.code === "unauthorized" ? "unauthorized" : "error"}, ${e.message}, now())
      ON CONFLICT (country_id) DO UPDATE SET auth_status = EXCLUDED.auth_status, last_error = EXCLUDED.last_error, last_checked_at = now()`);
    await logIngestion(db, { countryId: job.countryId, source: "catchup", result: "failure", error: e.message, errorCode: e.code });
    await recordFailure(db, deps.alert, { countryId: job.countryId, error: e.message });
    throw e;
  }
  return result;
}

/** Countries whose connector is due for a scheduled catch-up: verified token, interval elapsed, failure backoff elapsed. */
export async function dueCatchUps(db: Db, now: Date = new Date()): Promise<string[]> {
  const rows = await db.execute<{ country_id: string; auth_status: string; consecutive_failures: number; last_catchup_at: Date | null; last_checked_at: Date | null; catch_up_interval_min: number }>(
    sql`SELECT country_id, auth_status, consecutive_failures, last_catchup_at, last_checked_at, catch_up_interval_min FROM kobo_connectors`,
  );
  const due: string[] = [];
  for (const r of rows.rows) {
    if (r.auth_status !== "ok" && r.auth_status !== "error") continue;
    if (!(await loadKoboCredentials(db, r.country_id))) continue;
    if (r.last_catchup_at && new Date(r.last_catchup_at).getTime() > now.getTime() - r.catch_up_interval_min * 60_000) continue;
    const wait = backoffMinutes(Number(r.consecutive_failures));
    if (wait > 0 && r.last_checked_at && new Date(r.last_checked_at).getTime() > now.getTime() - wait * 60_000) continue;
    due.push(r.country_id);
  }
  return due;
}
