import { and, eq, sql } from "drizzle-orm";
import { forms, submissions, type Db, type FormRow } from "@mdp/db";
import { normalisationConfigSchema, type IngestSubmissionJob, type NormalisationConfig } from "@mdp/shared";
import { getKoboClient } from "./connector";
import { discoverForms, loadSchemaIndex, resolveSubmissionVersion, syncFormSchema } from "./forms";
import { logIngestion, recordFailure, recordSuccess, type AlertSink } from "./failures";
import { KoboClient } from "./kobo";
import { getGeoIndexFor } from "./geo-index";
import { resolvePlace, type PlaceResolution } from "./geo-resolve";
import {
  displayLabel, extractPlace, locationKey, normaliseSubject, normaliseTime, NORMALISATION_VERSION, type Payload,
} from "./normalise";
import { recordQuarantine } from "./quarantine";
import { sha256, truncate } from "./text";

export interface IngestDeps {
  db: Db;
  alert: AlertSink;
  /** Injectable for tests; defaults to the configured connector. */
  kobo?: () => Promise<KoboClient | null>;
  now?: () => Date;
}

export type IngestStatus = "inserted" | "duplicate" | "rejected";
export interface IngestResult {
  status: IngestStatus;
  submissionId?: string;
  koboUuid?: string;
  location?: "resolved" | "quarantined" | "missing";
  reason?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** KoBo UUID of a submission: `_uuid`, else the `uuid:` of meta/instanceID. */
export function extractKoboUuid(payload: Payload): string | null {
  const direct = payload._uuid;
  if (typeof direct === "string" && UUID_RE.test(direct)) return direct.toLowerCase();
  const inst = payload["meta/instanceID"];
  if (typeof inst === "string") {
    const m = /uuid:([0-9a-f-]{36})/i.exec(inst);
    if (m && UUID_RE.test(m[1] as string)) return (m[1] as string).toLowerCase();
  }
  return null;
}

function submissionTime(payload: Payload, fallback: Date): Date {
  const v = payload._submission_time;
  if (typeof v === "string") {
    // KoBo gives a naive UTC timestamp ("2026-03-02T08:15:00") or an ISO string with offset.
    const d = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(v) ? v : `${v}Z`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return fallback;
}

async function findOrCreateForm(deps: IngestDeps, countryId: string, payload: Payload, assetUid: string | null | undefined): Promise<FormRow> {
  const xform = typeof payload._xform_id_string === "string" ? payload._xform_id_string : null;
  const lookup = async () => {
    const rows = await deps.db.select().from(forms).where(eq(forms.countryId, countryId));
    return rows.find((f) => (assetUid && f.assetUid === assetUid) || (xform && (f.assetUid === xform || f.xformIdString === xform)));
  };
  let form = await lookup();
  if (form) return form;
  // Unknown form: try discovery, then keep the data under a placeholder so that nothing is lost; an administrator maps it later.
  const kobo = await (deps.kobo ?? (() => getKoboClient(deps.db, countryId)))();
  if (kobo) {
    try {
      await discoverForms(deps.db, kobo, countryId);
      form = await lookup();
      if (form) return form;
    } catch {
      /* discovery is best effort here */
    }
  }
  const uid = assetUid ?? xform;
  if (!uid) throw new Error("Cannot tell which form the submission belongs to");
  await deps.db.execute(sql`INSERT INTO forms (country_id, asset_uid, xform_id_string, name) VALUES (${countryId}, ${uid}, ${xform ?? uid}, ${uid})
    ON CONFLICT (country_id, asset_uid) DO NOTHING`);
  const [created] = await deps.db.select().from(forms).where(and(eq(forms.countryId, countryId), eq(forms.assetUid, uid)));
  return created!;
}

function extractAttachments(payload: Payload): unknown[] {
  const a = payload._attachments;
  if (!Array.isArray(a)) return [];
  // References only (R-KB-7): identifiers and names, never the file content.
  return a.map((x) => {
    const o = (x ?? {}) as Record<string, unknown>;
    return { id: o.id ?? o.attachment_uid ?? null, filename: o.filename ?? o.media_file_basename ?? null, mimetype: o.mimetype ?? null, download_url: o.download_url ?? null };
  });
}

/**
 * Stores one KoBo submission. Idempotent on the KoBo UUID (R-KB-3, R-NF-8): delivering the same submission twice, by
 * webhook, by catch-up or both, produces one row. The raw payload is stored unmodified (R-KB-5). A normalisation error
 * never loses the submission: it is stored with status 'error' and can be reprocessed.
 *
 * Throws on infrastructure errors (database, KoBo unreachable) so that the queue retries; returns 'rejected' for payloads
 * that can never be valid.
 */
export async function ingestSubmission(
  deps: IngestDeps,
  job: IngestSubmissionJob,
  opts: { form?: FormRow; koboClient?: KoboClient | null; retryCount?: number; finalAttempt?: boolean } = {},
): Promise<IngestResult> {
  const { db } = deps;
  const payload = job.payload as Payload;
  const koboUuid = extractKoboUuid(payload);
  if (!koboUuid) {
    await logIngestion(db, { countryId: job.countryId, source: job.source, result: "failure", errorCode: "invalid_payload", error: "Submission has no valid _uuid", retryCount: opts.retryCount ?? 0 });
    return { status: "rejected", reason: "invalid_payload" };
  }
  let form: FormRow | undefined = opts.form;
  try {
    form = form ?? (await findOrCreateForm(deps, job.countryId, payload, job.assetUid));
    const kobo = opts.koboClient !== undefined ? opts.koboClient : await (deps.kobo ?? (() => getKoboClient(db, job.countryId)))();
    const now = (deps.now ?? (() => new Date()))();
    const submittedAt = submissionTime(payload, now);

    // Cheap duplicate check before the heavier work; the unique key below is the real guard.
    const dup = await db.execute(sql`SELECT 1 FROM submission_keys WHERE kobo_uuid = ${koboUuid}`);
    if (dup.rows.length) {
      if (job.source === "webhook") await logIngestion(db, { countryId: job.countryId, formId: form.id, koboUuid, source: job.source, result: "duplicate" });
      return { status: "duplicate", koboUuid };
    }

    let version = await resolveSubmissionVersion(db, kobo, form, typeof payload.__version__ === "string" ? payload.__version__ : null);
    if (!version.versionId && kobo) {
      await syncFormSchema(db, kobo, form);
      version = await resolveSubmissionVersion(db, kobo, form, typeof payload.__version__ === "string" ? payload.__version__ : null);
    }
    const schema = await loadSchemaIndex(db, version.versionId);

    // Normalisation (SRS 5.1). Any error here keeps the raw row with status 'error'.
    let norm: Normalised | null = null;
    let normError: string | null = null;
    try {
      norm = await normalisePayload(deps, form, job.countryId, payload, submittedAt, schema.choiceLabels, now);
    } catch (err) {
      normError = truncate((err as Error).message, 500);
    }

    const outcome = await db.transaction(async (tx) => {
      const key = await tx.execute<{ id: string }>(
        sql`INSERT INTO submission_keys (kobo_uuid, submitted_at) VALUES (${koboUuid}, ${submittedAt}) ON CONFLICT (kobo_uuid) DO NOTHING RETURNING id`,
      );
      const id = key.rows[0]?.id;
      if (!id) return { duplicate: true as const };
      const place = norm?.place;
      await tx.insert(submissions).values({
        id, koboUuid, koboId: typeof payload._id === "number" ? payload._id : null,
        rootUuid: typeof payload["meta/rootUuid"] === "string" && UUID_RE.test((payload["meta/rootUuid"] as string).replace(/^uuid:/, "")) ? (payload["meta/rootUuid"] as string).replace(/^uuid:/, "") : null,
        countryId: job.countryId, projectId: form!.projectId, formId: form!.id, formVersionId: version.versionId,
        koboVersion: typeof payload.__version__ === "string" ? payload.__version__ : null, versionExact: version.exact,
        submittedAt, collectedBy: typeof payload._submitted_by === "string" ? payload._submitted_by : null,
        receivedVia: job.source, payload, payloadSha256: sha256(JSON.stringify(payload)), attachments: extractAttachments(payload),
        normalisationStatus: norm ? "ok" : "error", normalisationError: normError, normalisationVersion: NORMALISATION_VERSION,
        qualityFlags: norm?.flags ?? ["normalisation_error"],
        eventAt: norm?.time.at ?? null, eventDate: norm?.time.date ?? null,
        locationStatus: place?.resolution.status ?? "missing",
        locationKey: place?.key ?? null, locationLabel: place?.label ?? null,
        unitId: place?.resolution.status === "resolved" ? place.resolution.unitId : null,
        unitLevel: place?.resolution.status === "resolved" ? place.resolution.level : null,
        siteId: place?.resolution.siteId ?? null,
        latitude: place?.input.point?.latitude ?? null, longitude: place?.input.point?.longitude ?? null,
        subjectKind: norm?.subject.kind ?? null, subjectCount: norm?.subject.count ?? null, subject: norm?.subject.attributes ?? null,
        normalisedAt: norm ? now : null,
      });
      if (place?.resolution.status === "quarantined") {
        await recordQuarantine(tx, { countryId: job.countryId, place: place.input, reason: place.resolution.reason, projectId: form!.projectId, formId: form!.id });
      }
      await tx.execute(sql`UPDATE forms SET last_submission_at = GREATEST(COALESCE(last_submission_at, ${submittedAt}), ${submittedAt}) WHERE id = ${form!.id}`);
      return { duplicate: false as const, id, location: place?.resolution.status ?? ("missing" as const) };
    });

    if (outcome.duplicate) {
      if (job.source === "webhook") await logIngestion(db, { countryId: job.countryId, formId: form.id, koboUuid, source: job.source, result: "duplicate" });
      return { status: "duplicate", koboUuid };
    }
    if (job.source === "webhook") {
      await db.execute(sql`UPDATE kobo_connectors SET last_webhook_at = now() WHERE country_id = ${job.countryId}`);
    }
    const result = outcome.location === "quarantined" ? "quarantined" : normError ? "failure" : "success";
    if (job.source !== "catchup" || result !== "success") {
      await logIngestion(db, {
        countryId: job.countryId, formId: form.id, koboUuid, source: job.source, result,
        error: normError, errorCode: normError ? "normalisation_error" : null, retryCount: opts.retryCount ?? 0,
      });
    }
    if (normError) await recordFailure(db, deps.alert, { countryId: job.countryId, formId: form.id, error: `normalisation: ${normError}` });
    else await recordSuccess(db, { countryId: job.countryId, formId: form.id });
    return { status: "inserted", submissionId: outcome.id, koboUuid, location: outcome.location };
  } catch (err) {
    const message = (err as Error).message;
    await logIngestion(db, { countryId: job.countryId, formId: form?.id ?? null, koboUuid, source: job.source, result: "failure", error: message, errorCode: "ingest_error", retryCount: opts.retryCount ?? 0 }).catch(() => undefined);
    // Only an exhausted retry counts toward the consecutive-failure streak.
    if (opts.finalAttempt) await recordFailure(db, deps.alert, { countryId: job.countryId, formId: form?.id ?? null, error: message });
    throw err;
  }
}

interface Normalised {
  time: ReturnType<typeof normaliseTime>;
  subject: ReturnType<typeof normaliseSubject>;
  place: { input: ReturnType<typeof extractPlace>; resolution: PlaceResolution; key: string | null; label: string | null };
  flags: string[];
}

/** Pure-ish pipeline shared with reprocessing: time, subject, place (with reference lookup). */
export async function normalisePayload(
  deps: Pick<IngestDeps, "db">,
  form: Pick<FormRow, "normalisation" | "countryId">,
  countryId: string,
  payload: Payload,
  submittedAt: Date,
  labeller: (path: string, value: string) => string[],
  now: Date,
): Promise<Normalised> {
  const cfg: NormalisationConfig = normalisationConfigSchema.parse(form.normalisation ?? {});
  const time = normaliseTime(payload, cfg.time, submittedAt, now);
  const subject = normaliseSubject(payload, cfg.subject);
  const input = extractPlace(payload, cfg.place, labeller);
  const index = await getGeoIndexFor(deps.db, countryId);
  const resolution = await resolvePlace(deps.db, index, countryId, input);
  const flags = [...time.flags, ...subject.flags, ...resolution.flags];
  if (resolution.status === "missing") flags.push("location_missing");
  return { time, subject, place: { input, resolution, key: locationKey(input), label: displayLabel(input) }, flags };
}
