import { sql } from "drizzle-orm";
import { pgArray } from "./text";
import { forms, type Db } from "@mdp/db";
import { eq } from "drizzle-orm";
import type { ReprocessJob } from "@mdp/shared";
import { loadSchemaIndex } from "./forms";
import { logIngestion } from "./failures";
import { normalisePayload } from "./ingest";
import { invalidateGeoIndex } from "./geo-resolve";
import { excludedFieldsOf, NORMALISATION_VERSION, stripExcludedFields, type Payload } from "./normalise";
import { recordQuarantine } from "./quarantine";
import { sha256, truncate } from "./text";

/**
 * Re-normalises stored submissions from their raw payload (R-KB-5): after a change of the form configuration or of the
 * geographic reference. The raw payload is only read, except that questions the form now excludes as personal data
 * (R-NF-15) are removed from it. Superseded and deleted rows are re-normalised too (they stay consistent for the audit
 * trail) but are not counted again in the quarantine. Resumable by keyset on (submitted_at, id).
 */
export async function reprocessForm(db: Db, job: ReprocessJob, batchSize = 500): Promise<{ processed: number; errors: number; purged?: number }> {
  const [form] = await db.select().from(forms).where(eq(forms.id, job.formId));
  if (!form || form.countryId !== job.countryId) return { processed: 0, errors: 0 };
  invalidateGeoIndex(job.countryId);
  let processed = 0;
  let errors = 0;
  let purged = 0;
  const excluded = excludedFieldsOf(form.normalisation);
  let cursor: { at: Date; id: string } | null = null;
  const now = new Date();
  for (;;) {
    const rows: { rows: { id: string; submitted_at: Date; payload: Payload; form_version_id: string | null; live: boolean }[] } = await db.execute(sql`
      SELECT id, submitted_at, payload, form_version_id, (superseded_by IS NULL AND kobo_deleted_at IS NULL) AS live FROM submissions
      WHERE form_id = ${form.id} AND payload_purge_kind IS DISTINCT FROM 'erased' -- erased by retention (0078): nothing left to re-read
        ${cursor ? sql`AND (submitted_at, id) > (${cursor.at}, ${cursor.id})` : sql``}
      ORDER BY submitted_at, id LIMIT ${batchSize}`);
    if (!rows.rows.length) break;
    for (const r of rows.rows) {
      const schema = await loadSchemaIndex(db, r.form_version_id);
      const payload = stripExcludedFields(r.payload, excluded);
      if (payload !== r.payload && JSON.stringify(payload) !== JSON.stringify(r.payload)) {
        await db.execute(sql`UPDATE submissions SET payload = ${JSON.stringify(payload)}::jsonb, payload_sha256 = ${sha256(JSON.stringify(payload))}
          WHERE id = ${r.id} AND submitted_at = ${r.submitted_at}`);
        purged++;
      }
      try {
        const n = await normalisePayload({ db }, form, form.countryId, payload, r.submitted_at, schema.choiceLabels, now);
        const res = n.place.resolution;
        await db.transaction(async (tx) => {
          await tx.execute(sql`UPDATE submissions SET normalisation_status = 'ok', normalisation_error = NULL, normalisation_version = ${NORMALISATION_VERSION},
            quality_flags = ${pgArray(n.flags)}::text[], event_at = ${n.time.at}, event_date = ${n.time.date}::date,
            location_status = ${res.status}, location_key = ${n.place.key}, location_label = ${n.place.label},
            unit_id = ${res.status === "resolved" ? res.unitId : null}, unit_level = ${res.status === "resolved" ? res.level : null}, site_id = ${res.siteId},
            subject_kind = ${n.subject.kind}, subject_count = ${n.subject.count}, subject = ${JSON.stringify(n.subject.attributes)}::jsonb,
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
