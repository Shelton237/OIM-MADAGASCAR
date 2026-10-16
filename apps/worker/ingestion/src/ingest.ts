import { and, eq, sql } from "drizzle-orm";
import { forms, noteSourceChange, recordAudit, submissions, type Db, type Executor, type FormRow } from "@mdp/db";
import { normalisationConfigSchema, QUALITY_METRIC_FLAGS, type IngestSubmissionJob, type NormalisationConfig } from "@mdp/shared";
import { getKoboClient } from "./connector";
import type { DerivedSchema } from "./derive";
import { discoverForms, loadSchemaIndex, resolveSubmissionVersion, syncFormSchema } from "./forms";
import { logIngestion, recordFailure, recordSuccess, type AlertSink } from "./failures";
import { KoboClient } from "./kobo";
import { getGeoIndexFor } from "./geo-index";
import { resolvePlace, type PlaceResolution } from "./geo-resolve";
import {
  displayLabel, excludedFieldsOf, extractPlace, geopointFieldsOf, geopointPrecisionOf, locationKey, normaliseSubject, normaliseTime, NORMALISATION_VERSION,
  roundGeopoints, stripExcludedFields, subjectJson, type Payload,
} from "./normalise";
import { assessQuality, findDuplicate, loadOutlierStats, type QualityAssessment } from "./quality";
import { recordQuarantine } from "./quarantine";
import { pgArray, sha256, truncate } from "./text";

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
  /** Earlier revisions of the same KoBo submission that this one superseded (KoBo edit). */
  superseded?: string[];
  /** Set when a newer revision is already stored: this row is kept for audit but superseded at once. */
  supersededBy?: string | null;
  /** Earlier usable submission with the same duplicate signature (ADR-0019). */
  duplicateOf?: string | null;
  /** Codes of the validated or published batches this revision sent back to review (ADR-0019). */
  reopened?: string[];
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

/** KoBo timestamps are naive UTC ("2026-03-02T08:15:00") or ISO strings with an offset. */
export function parseKoboTime(v: unknown): Date | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const d = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(v) ? v : `${v}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function submissionTime(payload: Payload, fallback: Date): Date {
  return parseKoboTime(payload._submission_time) ?? fallback;
}

function uuidOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/^uuid:/i, "");
  return UUID_RE.test(s) ? s.toLowerCase() : null;
}

/** `_validation_status.uid` (validation_status_approved, validation_status_not_approved, validation_status_on_hold), or null. */
export function koboValidationStatus(payload: Payload): string | null {
  const v = payload._validation_status;
  const uid = typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>).uid : v;
  return typeof uid === "string" && uid.trim() ? truncate(uid.trim(), 100) : null;
}

/** KoBo `_id`: stable across edits of a submission (the uuid changes, the record id does not). */
export function koboRecordId(payload: Payload): number | null {
  const v = payload._id;
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Identity of a submission across KoBo edits. An edit gets a new `_uuid`; `meta/rootUuid` keeps the uuid of the original
 * and `meta/deprecatedID` names the revision it replaces. An original without rootUuid is its own root.
 */
export interface SubmissionIdentity {
  koboUuid: string;
  koboId: number | null;
  rootUuid: string;
  deprecatedUuid: string | null;
  lastEditedAt: Date | null;
  validationStatus: string | null;
}
export function submissionIdentity(payload: Payload, koboUuid: string): SubmissionIdentity {
  return {
    koboUuid,
    koboId: koboRecordId(payload),
    rootUuid: uuidOf(payload["meta/rootUuid"]) ?? koboUuid,
    deprecatedUuid: uuidOf(payload["meta/deprecatedID"]),
    lastEditedAt: parseKoboTime(payload._last_edited),
    validationStatus: koboValidationStatus(payload),
  };
}

export interface RevisionOutcome {
  /** Latest revision of the group (the only one analytics count). */
  winnerId: string;
  /** Payload hash of every revision of the group, by id (audit of the edit: which content replaced which). */
  payloadSha256: Record<string, string>;
  /** Rows newly marked superseded by this call. */
  supersededIds: string[];
  /** Batch (dataset) the latest revision joined because an earlier revision belonged to it, if any. */
  inheritedDatasetId: string | null;
}

/**
 * Keeps exactly one live revision per KoBo submission (same form and same root uuid, or same KoBo `_id`). The latest is
 * the one no other revision names in meta/deprecatedID, then an edit rather than the original, then the latest
 * `_last_edited` / `_submission_time`, then the latest ingestion. Earlier revisions stay in the table, unmodified apart
 * from `superseded_by`, for the audit trail; the latest one joins the batch an earlier revision belonged to. Runs inside
 * the transaction that inserted the new revision, after the advisory locks taken by ingestSubmission.
 */
export async function applySupersession(tx: Executor, s: { formId: string; rootUuid: string; koboId: number | null }): Promise<RevisionOutcome | null> {
  const keys = await tx.execute<{ id: string; submitted_at: Date }>(sql`SELECT id, submitted_at FROM submission_keys
    WHERE form_id = ${s.formId} AND (root_uuid = ${s.rootUuid} ${s.koboId !== null ? sql`OR kobo_id = ${s.koboId}` : sql``})`);
  if (keys.rows.length < 2) return null;
  const ids = keys.rows.map((k) => k.id);
  const times = pgArray(keys.rows.map((k) => new Date(k.submitted_at).toISOString()));
  // submitted_at = ANY(...) lets the planner prune the monthly partitions.
  const rows = await tx.execute<{ id: string; submitted_at: Date; kobo_uuid: string; root_uuid: string | null; deprecated_uuid: string | null; kobo_last_edited_at: Date | null; ingested_at: Date; superseded_by: string | null; payload_sha256: string }>(
    sql`SELECT id, submitted_at, kobo_uuid::text AS kobo_uuid, root_uuid::text AS root_uuid, deprecated_uuid::text AS deprecated_uuid,
               kobo_last_edited_at, ingested_at, superseded_by, payload_sha256
        FROM submissions WHERE submitted_at = ANY(${times}::timestamptz[]) AND id = ANY(${pgArray(ids)}::uuid[])`,
  );
  if (rows.rows.length < 2) return null;
  const replaced = new Set(rows.rows.map((r) => r.deprecated_uuid).filter((x): x is string => !!x));
  // The original (its own root) is older than any edit of it, whatever the order of arrival.
  const isOriginal = (r: { kobo_uuid: string; root_uuid: string | null }) => (r.root_uuid ?? r.kobo_uuid) === r.kobo_uuid;
  const ms = (d: Date | null) => (d ? new Date(d).getTime() : 0);
  const ranked = [...rows.rows].sort(
    (a, b) =>
      Number(replaced.has(a.kobo_uuid)) - Number(replaced.has(b.kobo_uuid)) ||
      Number(isOriginal(a)) - Number(isOriginal(b)) ||
      ms(b.kobo_last_edited_at ?? b.submitted_at) - ms(a.kobo_last_edited_at ?? a.submitted_at) ||
      ms(b.ingested_at) - ms(a.ingested_at) ||
      (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
  const winner = ranked[0]!;
  const losers = ranked.slice(1).filter((r) => r.superseded_by !== winner.id);
  let supersededIds: string[] = [];
  if (losers.length) {
    const r = await tx.execute<{ id: string }>(sql`UPDATE submissions
      SET superseded_by = ${winner.id}, superseded_at = COALESCE(superseded_at, now()), lifecycle_changed_at = now()
      WHERE submitted_at = ANY(${pgArray(losers.map((l) => new Date(l.submitted_at).toISOString()))}::timestamptz[])
        AND id = ANY(${pgArray(losers.map((l) => l.id))}::uuid[]) RETURNING id`);
    supersededIds = r.rows.map((x) => x.id);
  }
  if (winner.superseded_by) {
    await tx.execute(sql`UPDATE submissions SET superseded_by = NULL, superseded_at = NULL, lifecycle_changed_at = now()
      WHERE id = ${winner.id} AND submitted_at = ${winner.submitted_at}`);
  }
  // Batch membership follows the submission: the latest revision joins the batch of an earlier one (no-op when it has one).
  const others = ranked.slice(1).map((r) => r.id);
  const ds = await tx.execute<{ dataset_id: string }>(sql`INSERT INTO dataset_submissions (dataset_id, submission_id)
    SELECT ds.dataset_id, ${winner.id}::uuid FROM dataset_submissions ds WHERE ds.submission_id = ANY(${pgArray(others)}::uuid[])
    ORDER BY ds.added_at DESC LIMIT 1
    ON CONFLICT DO NOTHING RETURNING dataset_id`);
  return {
    winnerId: winner.id,
    payloadSha256: Object.fromEntries(rows.rows.map((r) => [r.id, r.payload_sha256])),
    supersededIds,
    inheritedDatasetId: ds.rows[0]?.dataset_id ?? null,
  };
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
 * webhook, by catch-up or both, produces one row. The raw payload is stored as received (R-KB-5) except for the
 * questions the form excludes as personal data (R-NF-15), which never reach the database. A KoBo edit (new uuid, same
 * root) supersedes the earlier revision. A normalisation error never loses the submission: it is stored with status
 * 'error' and can be reprocessed.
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
  const received = job.payload as Payload;
  const koboUuid = extractKoboUuid(received);
  if (!koboUuid) {
    await logIngestion(db, { countryId: job.countryId, source: job.source, result: "failure", errorCode: "invalid_payload", error: "Submission has no valid _uuid", retryCount: opts.retryCount ?? 0 });
    return { status: "rejected", reason: "invalid_payload" };
  }
  let form: FormRow | undefined = opts.form;
  try {
    form = form ?? (await findOrCreateForm(deps, job.countryId, received, job.assetUid));
    // Identity and KoBo metadata come from the payload as received; everything stored or normalised uses the copy
    // without the excluded questions (R-NF-15).
    const identity = submissionIdentity(received, koboUuid);
    const payload = roundGeopoints(
      stripExcludedFields(received, excludedFieldsOf(form.normalisation)),
      geopointPrecisionOf(form.normalisation),
      geopointFieldsOf(form.normalisation),
    );
    const koboVersion = typeof received.__version__ === "string" ? received.__version__ : null;
    const kobo = opts.koboClient !== undefined ? opts.koboClient : await (deps.kobo ?? (() => getKoboClient(db, job.countryId)))();
    const now = (deps.now ?? (() => new Date()))();
    const submittedAt = submissionTime(received, now);

    // Cheap duplicate check before the heavier work; the unique key below is the real guard.
    const dup = await db.execute(sql`SELECT 1 FROM submission_keys WHERE kobo_uuid = ${koboUuid}`);
    if (dup.rows.length) {
      if (job.source === "webhook") await logIngestion(db, { countryId: job.countryId, formId: form.id, koboUuid, source: job.source, result: "duplicate" });
      return { status: "duplicate", koboUuid };
    }

    let version = await resolveSubmissionVersion(db, kobo, form, koboVersion);
    if (!version.versionId && kobo) {
      await syncFormSchema(db, kobo, form);
      version = await resolveSubmissionVersion(db, kobo, form, koboVersion);
    }
    const schema = await loadSchemaIndex(db, version.versionId);

    // Normalisation (SRS 5.1). Any error here keeps the raw row with status 'error'.
    let norm: Normalised | null = null;
    let normError: string | null = null;
    try {
      norm = await normalisePayload(deps, form, job.countryId, payload, submittedAt, schema.choiceLabels, now, { schema: schema.schema, projectId: form.projectId, formId: form.id });
    } catch (err) {
      normError = truncate((err as Error).message, 500);
    }

    const outcome = await db.transaction(async (tx) => {
      // The revisions of one KoBo submission are serialised, so that concurrent deliveries agree on the latest one.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`mdp-submission:${form!.id}:${identity.rootUuid}`}, 0))`);
      if (identity.koboId !== null) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`mdp-submission:${form!.id}:id:${identity.koboId}`}, 0))`);
      const quality = norm?.quality ?? null;
      const key = await tx.execute<{ id: string }>(
        sql`INSERT INTO submission_keys (kobo_uuid, submitted_at, form_id, root_uuid, kobo_id, duplicate_key)
            VALUES (${koboUuid}, ${submittedAt}, ${form!.id}, ${identity.rootUuid}, ${identity.koboId}, ${quality?.signature ?? null})
            ON CONFLICT (kobo_uuid) DO NOTHING RETURNING id`,
      );
      const id = key.rows[0]?.id;
      if (!id) return { duplicate: true as const };
      // Duplicate suspicion (ADR-0019): an earlier usable record of the project with the same signature.
      const duplicateOf = quality?.signature
        ? await findDuplicate(tx, { signature: quality.signature, selfId: id, formId: form!.id, rootUuid: identity.rootUuid, koboId: identity.koboId })
        : null;
      const place = norm?.place;
      await tx.insert(submissions).values({
        id, koboUuid, koboId: identity.koboId, rootUuid: identity.rootUuid, deprecatedUuid: identity.deprecatedUuid,
        koboLastEditedAt: identity.lastEditedAt, validationStatus: identity.validationStatus,
        countryId: job.countryId, projectId: form!.projectId, formId: form!.id, formVersionId: version.versionId,
        koboVersion, versionExact: version.exact,
        submittedAt, collectedBy: typeof payload._submitted_by === "string" ? payload._submitted_by : null,
        receivedVia: job.source, payload, payloadSha256: sha256(JSON.stringify(payload)), attachments: extractAttachments(payload),
        normalisationStatus: norm ? "ok" : "error", normalisationError: normError, normalisationVersion: NORMALISATION_VERSION,
        qualityFlags: norm ? [...norm.flags, ...(duplicateOf ? [QUALITY_METRIC_FLAGS.duplicate] : [])] : ["normalisation_error"],
        delayHours: numericOrNull(quality?.delayHours),
        completeness: numericOrNull(quality?.completeness),
        duplicateOf,
        eventAt: norm?.time.at ?? null, eventDate: norm?.time.date ?? null,
        locationStatus: place?.resolution.status ?? "missing",
        locationKey: place?.key ?? null, locationLabel: place?.label ?? null,
        unitId: place?.resolution.status === "resolved" ? place.resolution.unitId : null,
        unitLevel: place?.resolution.status === "resolved" ? place.resolution.level : null,
        siteId: place?.resolution.siteId ?? null,
        latitude: place?.input.point?.latitude ?? null, longitude: place?.input.point?.longitude ?? null,
        subjectKind: norm?.subject.kind ?? null, subjectCount: norm?.subject.count ?? null, subject: norm ? subjectJson(norm.subject) : null,
        normalisedAt: norm ? now : null,
      });
      const revision = await applySupersession(tx, { formId: form!.id, rootUuid: identity.rootUuid, koboId: identity.koboId });
      const supersededBy = revision && revision.winnerId !== id ? revision.winnerId : null;
      // A KoBo edit is a sensitive change: journaled (hashes only, never the payload) and, when it touches a validated or
      // published batch, that batch goes back to review in this same transaction (ADR-0019).
      let reopened: string[] = [];
      if (revision && revision.supersededIds.length) {
        await recordAudit(tx, {
          actor: null,
          countryId: job.countryId,
          projectId: form!.projectId,
          action: "submission.revised",
          entityType: "submission",
          entityId: revision.winnerId,
          previous: { superseded: revision.supersededIds.map((sid) => ({ id: sid, payloadSha256: revision.payloadSha256[sid] ?? null })) },
          next: {
            id: revision.winnerId, payloadSha256: revision.payloadSha256[revision.winnerId] ?? null, formId: form!.id, rootUuid: identity.rootUuid,
            koboId: identity.koboId, datasetId: revision.inheritedDatasetId, source: job.source,
          },
        });
        const changes = await noteSourceChange(tx, { submissionIds: [revision.winnerId, ...revision.supersededIds], kind: "kobo_revision" });
        reopened = changes.filter((c) => c.reopened).map((c) => c.code);
      }
      // An outdated revision delivered late does not count as an occurrence of an unknown place.
      if (place?.resolution.status === "quarantined" && !supersededBy) {
        await recordQuarantine(tx, { countryId: job.countryId, place: place.input, reason: place.resolution.reason, projectId: form!.projectId, formId: form!.id });
      }
      await tx.execute(sql`UPDATE forms SET last_submission_at = GREATEST(COALESCE(last_submission_at, ${submittedAt}), ${submittedAt}) WHERE id = ${form!.id}`);
      return { duplicate: false as const, id, location: place?.resolution.status ?? ("missing" as const), revision, supersededBy, duplicateOf, reopened };
    });

    if (outcome.duplicate) {
      if (job.source === "webhook") await logIngestion(db, { countryId: job.countryId, formId: form.id, koboUuid, source: job.source, result: "duplicate" });
      return { status: "duplicate", koboUuid };
    }
    if (job.source === "webhook") {
      await db.execute(sql`UPDATE kobo_connectors SET last_webhook_at = now() WHERE country_id = ${job.countryId}`);
    }
    const result = outcome.location === "quarantined" ? "quarantined" : normError ? "failure" : "success";
    const revision = outcome.revision
      ? {
          revision: {
            latestId: outcome.revision.winnerId, superseded: outcome.revision.supersededIds, inheritedDatasetId: outcome.revision.inheritedDatasetId,
            ...(outcome.reopened.length ? { reopened: outcome.reopened } : {}),
          },
        }
      : null;
    // Catch-up successes are summarised per run; edits are always journaled (which revision replaced which).
    if (job.source !== "catchup" || result !== "success" || revision) {
      await logIngestion(db, {
        countryId: job.countryId, formId: form.id, koboUuid, source: job.source, result,
        error: normError, errorCode: normError ? "normalisation_error" : null, retryCount: opts.retryCount ?? 0, details: revision,
      });
    }
    if (normError) await recordFailure(db, deps.alert, { countryId: job.countryId, formId: form.id, error: `normalisation: ${normError}` });
    else await recordSuccess(db, { countryId: job.countryId, formId: form.id });
    return {
      status: "inserted", submissionId: outcome.id, koboUuid, location: outcome.location,
      superseded: outcome.revision?.supersededIds ?? [], supersededBy: outcome.supersededBy, duplicateOf: outcome.duplicateOf,
      ...(outcome.reopened.length ? { reopened: outcome.reopened } : {}),
    };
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
  /** Quality metrics (ADR-0019); null when the caller did not ask for them. */
  quality: QualityAssessment | null;
}

/** Numeric column value (drizzle numeric columns take strings). */
export function numericOrNull(v: number | null | undefined): string | null {
  return v === null || v === undefined ? null : String(v);
}

/**
 * Pure-ish pipeline shared with reprocessing: time, subject, place (with reference lookup) and, when `quality` is given,
 * the quality metrics and validation rules of the form (ADR-0019). The quality flags are part of `flags`, except
 * `duplicate_suspected`, which needs the transaction that stores the record (see findDuplicate).
 */
export async function normalisePayload(
  deps: Pick<IngestDeps, "db">,
  form: Pick<FormRow, "normalisation" | "countryId">,
  countryId: string,
  payload: Payload,
  submittedAt: Date,
  labeller: (path: string, value: string) => string[],
  now: Date,
  quality?: { schema: DerivedSchema | null; projectId: string | null; formId: string },
): Promise<Normalised> {
  const cfg: NormalisationConfig = normalisationConfigSchema.parse(form.normalisation ?? {});
  const time = normaliseTime(payload, cfg.time, submittedAt, now);
  const subject = normaliseSubject(payload, cfg.subject);
  const input = extractPlace(payload, cfg.place, labeller);
  const index = await getGeoIndexFor(deps.db, countryId);
  const resolution = await resolvePlace(deps.db, index, countryId, input);
  const flags = [...time.flags, ...subject.flags, ...resolution.flags];
  if (resolution.status === "missing") flags.push("location_missing");
  const key = locationKey(input);
  let assessment: QualityAssessment | null = null;
  if (quality) {
    const stats = cfg.rules.some((r) => r.kind === "outlier") ? await loadOutlierStats(deps.db, quality.formId, cfg.rules, now) : undefined;
    const place = resolution.siteId ?? (resolution.status === "resolved" ? resolution.unitId : null) ?? key;
    assessment = assessQuality({ cfg, schema: quality.schema, payload, projectId: quality.projectId, submittedAt, time, place, stats });
    for (const f of assessment.flags) if (!flags.includes(f)) flags.push(f);
  }
  return { time, subject, place: { input, resolution, key, label: displayLabel(input) }, flags, quality: assessment };
}
