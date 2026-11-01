import { sql } from "drizzle-orm";
import type { Executor } from "@mdp/db";
import { getDataProtectionEnv } from "@mdp/shared";
import { minimiseForStorage, type Payload } from "./normalise";

/**
 * Short-lived store of webhook bodies (migration 0078 and 0083, ADR-0022, ADR-0027). The pg-boss job carries only the
 * row id; the row is deleted as soon as the submission is processed (or abandoned), by the hourly sweep once
 * `expires_at` is past (INBOX_FALLBACK_TTL_HOURS, 48 h by default), and by the daily retention purge as a safety net.
 *
 * What is stored is already minimised when the form is known and mapped to a project: the questions the form excludes
 * (R-NF-15, ADR-0011) are removed and the coordinates coarsened before the INSERT, so that no personal data waits in
 * this table. When the form is unknown (discovery pending) or not mapped yet, the body is stored as received and the
 * row is flagged `raw_personal_data_possible`; the job is queued with a higher priority and the ingestion applies the
 * exclusion when it stores the submission. Nothing here is ever logged.
 */

export const INBOX_FALLBACK_TTL_HOURS_DEFAULT = 48;

/** Fallback life of an inbox row, from the environment (validated at start-up; invalid values throw). */
export function inboxTtlHours(env: Record<string, string | undefined> = process.env): number {
  return getDataProtectionEnv(env).INBOX_FALLBACK_TTL_HOURS;
}

/** The form a webhook body belongs to, as far as the receiver can tell without calling KoBo. */
export interface IntakeForm {
  id: string;
  projectId: string | null;
  normalisation: unknown;
}

/**
 * Looks the form up like the ingestion does (asset uid of the URL first, then the payload's `_xform_id_string`), without
 * creating anything: discovery and placeholders are the worker's job.
 */
export async function findIntakeForm(db: Executor, countryId: string, assetUid: string | null, payload: Payload): Promise<IntakeForm | null> {
  const xform = typeof payload._xform_id_string === "string" && payload._xform_id_string.trim() ? payload._xform_id_string.trim() : null;
  if (!assetUid && !xform) return null;
  const r = await db.execute<{ id: string; project_id: string | null; normalisation: unknown }>(sql`
    SELECT id, project_id, normalisation FROM forms
     WHERE country_id = ${countryId}::uuid
       AND (${assetUid ? sql`asset_uid = ${assetUid}` : sql`false`} OR ${xform ? sql`asset_uid = ${xform} OR xform_id_string = ${xform}` : sql`false`})
     ORDER BY (asset_uid = ${assetUid ?? ""}) DESC, created_at
     LIMIT 1`);
  const row = r.rows[0];
  return row ? { id: row.id, projectId: row.project_id, normalisation: row.normalisation } : null;
}

export interface IntakeResult {
  payload: Payload;
  /** True when no exclusion could be applied: the body is stored as received and must be processed first. */
  rawPersonalDataPossible: boolean;
  formId: string | null;
}

/**
 * Applies the form's exclusion before storage. A form is considered configured once it is mapped to a project: that is
 * the step at which the data-protection focal point validates its excluded fields (ADR-0011). A known but unmapped
 * form, or an unknown one, cannot protect anything yet.
 */
export function prepareForInbox(payload: Payload, form: IntakeForm | null): IntakeResult {
  if (!form || !form.projectId) return { payload, rawPersonalDataPossible: true, formId: form?.id ?? null };
  return { payload: minimiseForStorage(payload, form.normalisation), rawPersonalDataPossible: false, formId: form.id };
}

export async function putInbox(
  db: Executor,
  row: { countryId: string; koboUuid: string; payload: Payload; rawPersonalDataPossible?: boolean; formId?: string | null; ttlHours?: number },
): Promise<string> {
  const ttl = row.ttlHours ?? inboxTtlHours();
  const r = await db.execute<{ id: string }>(sql`
    INSERT INTO ingestion_inbox (country_id, kobo_uuid, payload, expires_at, raw_personal_data_possible, form_id)
    VALUES (${row.countryId}::uuid, ${row.koboUuid}::uuid, ${JSON.stringify(row.payload)}::jsonb, now() + make_interval(hours => ${ttl}::int),
            ${row.rawPersonalDataPossible ?? false}, ${row.formId ?? null}::uuid)
    RETURNING id`);
  return r.rows[0]!.id;
}

/** The waiting body, or null when it was already processed, purged or erased. */
export async function readInbox(db: Executor, id: string): Promise<Payload | null> {
  const r = await db.execute<{ payload: Payload }>(sql`SELECT payload FROM ingestion_inbox WHERE id = ${id}::uuid`);
  return r.rows[0]?.payload ?? null;
}

export async function dropInbox(db: Executor, id: string): Promise<void> {
  await db.execute(sql`DELETE FROM ingestion_inbox WHERE id = ${id}::uuid`);
}

/**
 * Hourly sweep (`ingestion.inbox-purge`): rows past their fallback life. KoBo still holds the submissions; the
 * scheduled catch-up recovers them. Returns the number of rows deleted and, for the journal, how many of them were
 * still flagged as possibly carrying personal data.
 */
export async function purgeExpiredInbox(db: Executor, now: Date = new Date()): Promise<{ deleted: number; rawPersonalDataPossible: number }> {
  const r = await db.execute<{ raw: boolean }>(sql`
    DELETE FROM ingestion_inbox WHERE expires_at < ${now.toISOString()}::timestamptz RETURNING raw_personal_data_possible AS raw`);
  return { deleted: r.rows.length, rawPersonalDataPossible: r.rows.filter((x) => x.raw).length };
}
