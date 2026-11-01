import { sql } from "drizzle-orm";
import { pgArray } from "./text";
import { forms, type Db } from "@mdp/db";
import { eq } from "drizzle-orm";
import { QUALITY_METRIC_FLAGS, type ReprocessJob } from "@mdp/shared";
import { loadSchemaIndex } from "./forms";
import { logIngestion } from "./failures";
import { normalisePayload, numericOrNull } from "./ingest";
import { findDuplicate } from "./quality";
import { invalidateGeoIndex } from "./geo-resolve";
import { minimiseForStorage, NORMALISATION_VERSION, subjectJson, type Payload } from "./normalise";
import { recordQuarantine } from "./quarantine";
import { sha256, truncate } from "./text";

/**
 * Re-normalises stored submissions from their raw payload (R-KB-5): after a change of the form configuration or of the
 * geographic reference. The raw payload is only read, except that questions the form now excludes as personal data
 * (R-NF-15) are removed from it. Superseded and deleted rows are re-normalised too (they stay consistent for the audit
 * trail) but are not counted again in the quarantine. Resumable by keyset on (submitted_at, id).
 *
 * Exclusion is one-way (ADR-0011, ADR-0027): a question excluded at reception, in the webhook inbox or at ingestion, is
 * not in the stored payload, so removing it from `excludeFields` later and reprocessing cannot bring it back. The
 * stored payload is the most complete copy the platform holds; KoBo keeps the original.
 *
 * The quality metrics (ADR-0019) are recomputed with the current configuration. Duplicate suspicion is re-evaluated in
 * (submitted_at, id) order: a usable record is a duplicate of an earlier usable record with the same signature.
 */
export async function reprocessForm(db: Db, job: ReprocessJob, batchSize = 500): Promise<{ processed: number; errors: number; purged?: number }> {
  const [form] = await db.select().from(forms).where(eq(forms.id, job.formId));
  if (!form || form.countryId !== job.countryId) return { processed: 0, errors: 0 };
  invalidateGeoIndex(job.countryId);
  let processed = 0;
  let errors = 0;
  let purged = 0;
  let cursor: { at: Date; id: string } | null = null;
  const now = new Date();
  for (;;) {
    const rows: {
      rows: { id: string; submitted_at: Date; payload: Payload; form_version_id: string | null; live: boolean; root_uuid: string; kobo_id: string | null }[];
    } = await db.execute(sql`
      SELECT id, submitted_at, payload, form_version_id, (superseded_by IS NULL AND kobo_deleted_at IS NULL) AS live,
             COALESCE(root_uuid, kobo_uuid)::text AS root_uuid, kobo_id::text AS kobo_id FROM submissions
      WHERE form_id = ${form.id} AND payload_purge_kind IS DISTINCT FROM 'erased' -- erased by retention (0078): nothing left to re-read
        ${cursor ? sql`AND (submitted_at, id) > (${cursor.at}, ${cursor.id})` : sql``}
      ORDER BY submitted_at, id LIMIT ${batchSize}`);
    if (!rows.rows.length) break;
    for (const r of rows.rows) {
      const schema = await loadSchemaIndex(db, r.form_version_id);
      // Minimisation applied to stored rows too: newly excluded questions and coarsened coordinates (R-NF-15).
      const payload = minimiseForStorage(r.payload, form.normalisation);
      if (payload !== r.payload && JSON.stringify(payload) !== JSON.stringify(r.payload)) {
        await db.execute(sql`UPDATE submissions SET payload = ${JSON.stringify(payload)}::jsonb, payload_sha256 = ${sha256(JSON.stringify(payload))}
          WHERE id = ${r.id} AND submitted_at = ${r.submitted_at}`);
        purged++;
      }
      try {
        // Raw rows carry timestamps as text: the pipeline needs a Date.
        const n = await normalisePayload({ db }, form, form.countryId, payload, new Date(r.submitted_at), schema.choiceLabels, now, {
          schema: schema.schema, projectId: form.projectId, formId: form.id,
        });
        const res = n.place.resolution;
        const q = n.quality;
        await db.transaction(async (tx) => {
          const signature = q?.signature ?? null;
          await tx.execute(sql`UPDATE submission_keys SET duplicate_key = ${signature} WHERE id = ${r.id}`);
          const duplicateOf =
            signature && r.live
              ? await findDuplicate(tx, {
                  signature, selfId: r.id, formId: form.id, rootUuid: r.root_uuid, koboId: r.kobo_id === null ? null : Number(r.kobo_id),
                  before: { at: new Date(r.submitted_at), id: r.id },
                })
              : null;
          const flags = [...n.flags, ...(duplicateOf ? [QUALITY_METRIC_FLAGS.duplicate] : [])];
          await tx.execute(sql`UPDATE submissions SET normalisation_status = 'ok', normalisation_error = NULL, normalisation_version = ${NORMALISATION_VERSION},
            quality_flags = ${pgArray(flags)}::text[], event_at = ${n.time.at}, event_date = ${n.time.date}::date,
            delay_hours = ${numericOrNull(q?.delayHours)}::numeric, completeness = ${numericOrNull(q?.completeness)}::numeric, duplicate_of = ${duplicateOf}::uuid,
            location_status = ${res.status}, location_key = ${n.place.key}, location_label = ${n.place.label},
            unit_id = ${res.status === "resolved" ? res.unitId : null}, unit_level = ${res.status === "resolved" ? res.level : null}, site_id = ${res.siteId},
            subject_kind = ${n.subject.kind}, subject_count = ${n.subject.count}, subject = ${JSON.stringify(subjectJson(n.subject))}::jsonb,
            project_id = ${form.projectId}, normalised_at = now()
            WHERE id = ${r.id} AND submitted_at = ${r.submitted_at}`);
          if (res.status === "quarantined" && r.live) {
            await recordQuarantine(tx, { countryId: form.countryId, place: n.place.input, reason: res.reason, projectId: form.projectId, formId: form.id });
          }
        });
      } catch (err) {
        errors++;
        await db.execute(sql`UPDATE submissions SET normalisation_status = 'error', normalisation_error = ${truncate((err as Error).message, 500)}
          WHERE id = ${r.id} AND submitted_at = ${r.submitted_at}`);
      }
      processed++;
    }
    const last = rows.rows[rows.rows.length - 1]!;
    cursor = { at: last.submitted_at, id: last.id };
  }
  await logIngestion(db, { countryId: job.countryId, formId: form.id, source: "reprocess", result: errors ? "failure" : "success", details: { processed, errors, purged }, error: errors ? `${errors} submission(s) failed to normalise` : null });
  return { processed, errors, ...(purged ? { purged } : {}) };
}
