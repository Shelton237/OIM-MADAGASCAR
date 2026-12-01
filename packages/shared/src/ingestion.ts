import { z } from "zod";

/**
 * Contracts of the ingestion zone (KoBo connector, forms, geography, quarantine). Owner: backend-ingestion.
 * Used by the route handlers (apps/web/app/api/(ingestion)) and by the worker jobs (apps/worker/ingestion).
 */

// ---- Queues (pg-boss) ------------------------------------------------------------------------------------------

export const INGESTION_QUEUES = {
  /** One KoBo submission delivered by the REST Service webhook. Data: IngestSubmissionJob. */
  submission: "ingestion.submission",
  /** Reconciliation pull from KoBo. Data: CatchUpJob. */
  catchUp: "ingestion.catch-up",
  /** Periodic tick that decides which forms are due for a catch-up (cron). */
  catchUpTick: "ingestion.catch-up-tick",
  /** Re-read the schema of a form from KoBo. Data: SchemaSyncJob. */
  schemaSync: "ingestion.schema-sync",
  /** Re-normalise stored submissions from their raw payload. Data: ReprocessJob. */
  reprocess: "ingestion.reprocess",
  /** Periodic reconciliation with KoBo (deletions, edits, validation status). Data: ReconcileJob. */
  reconcile: "ingestion.reconcile",
  /** Monthly partition maintenance (cron). */
  partitions: "ingestion.partitions",
  /** Hourly sweep of the webhook inbox rows past their fallback life (cron, ADR-0027). */
  inboxPurge: "ingestion.inbox-purge",
  /** Hourly watch over the quarantine of unresolved places: notification, reminder, escalation (cron). */
  quarantineWatch: "ingestion.quarantine-watch",
  /** E-mail alert request consumed by the notification worker. Data: IngestionAlertJob. */
  notification: "notifications.email",
} as const;

export interface IngestSubmissionJob {
  countryId: string;
  payload: Record<string, unknown>;
  /** KoBo asset uid when the webhook URL carries it (optional). */
  assetUid?: string | null;
  receivedAt: string;
  source: "webhook" | "catchup" | "manual";
}
/**
 * Webhook submission queued by reference (0078): the body waits in `ingestion_inbox` (already minimised when the form
 * is known and mapped, ADR-0027) and the job carries only its id, so that personal data never sits in the pg-boss job
 * tables.
 */
export interface IngestSubmissionRefJob {
  countryId: string;
  inboxId: string;
  assetUid?: string | null;
  receivedAt: string;
  source: "webhook";
}
export interface CatchUpJob {
  countryId: string;
  formId?: string | null;
  /** incremental: since the cursor minus the overlap; full: every submission of the form. */
  mode: "incremental" | "full";
  requestedBy?: string | null;
  /** Wall-clock budget of the run; forms left over are resumed by the next run. Defaults to a share of the job expiry. */
  timeBudgetMs?: number | null;
}
export interface ReconcileJob {
  countryId: string;
  /** One form, or every mapped form that is due. */
  formId?: string | null;
  requestedBy?: string | null;
  timeBudgetMs?: number | null;
}
export interface SchemaSyncJob {
  countryId: string;
  formId?: string | null;
  /** When true, also refresh the list of assets (discovery). */
  discover?: boolean;
}
export interface ReprocessJob {
  countryId: string;
  formId: string;
}
export interface IngestionAlertJob {
  kind: "ingestion.failure";
  countryId: string;
  to: string[];
  subject: string;
  text: string;
  formId?: string | null;
  consecutiveFailures: number;
}

// ---- Geography ------------------------------------------------------------------------------------------------

export const ADMIN_LEVELS = ["region", "district", "commune"] as const;
export type AdminLevel = (typeof ADMIN_LEVELS)[number];

export const SITE_TYPES = ["point_of_entry", "flow_monitoring_point", "health_facility", "other"] as const;
export type SiteType = (typeof SITE_TYPES)[number];

const text = (max = 300) => z.string().trim().min(1).max(max);
const optionalCode = z
  .string()
  .trim()
  .max(100)
  .transform((v) => (v === "" ? null : v))
  .nullish();

export const createUnitSchema = z.object({
  level: z.enum(ADMIN_LEVELS),
  parentId: z.uuid().nullish(),
  name: text(),
  nationalCode: optionalCode,
  iomCode: optionalCode,
  dhis2OrgUnitId: optionalCode,
  aliases: z.array(text()).max(50).default([]),
});
export type CreateUnitInput = z.infer<typeof createUnitSchema>;

export const updateUnitSchema = z
  .object({
    name: text(),
    parentId: z.uuid().nullable(),
    nationalCode: optionalCode,
    iomCode: optionalCode,
    dhis2OrgUnitId: optionalCode,
    status: z.enum(["active", "retired"]),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "At least one field is required");

export const listUnitsQuerySchema = z.object({
  level: z.enum(ADMIN_LEVELS).optional(),
  parentId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  status: z.enum(["active", "retired"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

/** CSV or JSON import of the reference (R-GEO-1). Rows are matched on (level, nationalCode) when a code is given. */
export const importUnitsSchema = z.object({
  rows: z
    .array(
      z.object({
        level: z.enum(ADMIN_LEVELS),
        name: text(),
        nationalCode: optionalCode,
        iomCode: optionalCode,
        dhis2OrgUnitId: optionalCode,
        /** National code of the parent unit (district -> region, commune -> district). */
        parentCode: optionalCode,
        aliases: z.array(text()).max(50).optional(),
      }),
    )
    .min(1)
    .max(20_000),
});
export type ImportUnitsInput = z.infer<typeof importUnitsSchema>;

export const addAliasSchema = z.object({ alias: text() });

const geoJsonGeometry = z.object({ type: z.enum(["Polygon", "MultiPolygon"]), coordinates: z.array(z.unknown()).min(1) });
export const importBoundariesSchema = z.object({
  name: text(),
  source: text(500),
  vintage: text(50),
  licence: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(2000).optional(),
  /** Feature property holding the national code used to attach each geometry to a unit. */
  codeProperty: text(100).default("national_code"),
  /** Level of the units the features belong to (required: the same code may exist at several levels). */
  level: z.enum(ADMIN_LEVELS),
  features: z
    .array(z.object({ type: z.literal("Feature"), properties: z.record(z.string(), z.unknown()).nullable(), geometry: geoJsonGeometry }))
    .min(1)
    .max(5_000),
  makeCurrent: z.boolean().default(true),
});
export type ImportBoundariesInput = z.infer<typeof importBoundariesSchema>;

export const createSiteSchema = z.object({
  code: text(100),
  name: text(),
  type: z.enum(SITE_TYPES).default("other"),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  /** Manual attachment, only for a site outside every polygon or when the boundaries are not loaded. */
  unitId: z.uuid().nullish(),
  iomCode: optionalCode,
  dhis2OrgUnitId: optionalCode,
  /** Other codes or names under which forms refer to this site (one KoBo list per form may use a different code). */
  aliases: z.array(text()).max(50).optional(),
});
export type CreateSiteInput = z.infer<typeof createSiteSchema>;

/**
 * Bulk import of monitoring sites (R-GEO-2): rows matched on `code`; existing sites are updated (name, type, position,
 * codes) and their aliases completed. `preset` names a set bundled with the platform (`GET /sites/presets`) used
 * instead of `rows`.
 */
export const importSitesSchema = z
  .object({
    rows: z.array(createSiteSchema).min(1).max(1000).optional(),
    preset: z.string().trim().min(1).max(60).optional(),
  })
  .refine((v) => !!v.rows !== !!v.preset, "Either rows or preset");
export type ImportSitesInput = z.infer<typeof importSitesSchema>;

export const updateSiteSchema = z
  .object({
    name: text(),
    type: z.enum(SITE_TYPES),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    unitId: z.uuid().nullable(),
    iomCode: optionalCode,
    dhis2OrgUnitId: optionalCode,
    active: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "At least one field is required");

export const listSitesQuerySchema = z.object({
  type: z.enum(SITE_TYPES).optional(),
  unitId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  unattached: z.stringbool().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

// ---- Quarantine -----------------------------------------------------------------------------------------------

export const listQuarantineQuerySchema = z.object({
  status: z.enum(["open", "resolved", "all"]).default("open"),
  projectId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

export const resolveQuarantineSchema = z.object({
  unitId: z.uuid(),
  /** Keep the mapping as a reusable name variant for the next imports (design 06, 5.2). */
  createAlias: z.boolean().default(true),
});
export const resolveQuarantineBulkSchema = resolveQuarantineSchema.extend({ ids: z.array(z.uuid()).min(1).max(100) });

export const unitSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(100),
  level: z.enum(ADMIN_LEVELS).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

// ---- Connector and forms --------------------------------------------------------------------------------------

/** ALLOW_INSECURE_OUTBOUND=true (or the former INTEGRATIONS_ALLOW_HTTP=true) in the server environment; false in a browser. */
export function insecureOutboundAllowedHere(): boolean {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.ALLOW_INSECURE_OUTBOUND === "true" || env?.INTEGRATIONS_ALLOW_HTTP === "true";
}

export const updateConnectorSchema = z
  .object({
    baseUrl: z
      .url()
      .max(300)
      // HTTPS only; plain http only for local development and tests (ALLOW_INSECURE_OUTBOUND=true, ADR-0022). The
      // server also refuses private addresses (outbound guard of @mdp/db).
      .refine((u) => /^https:\/\//i.test(u) || (/^http:\/\//i.test(u) && insecureOutboundAllowedHere()), "https only")
      .transform((u) => u.replace(/\/+$/, "")),
    /** Write-only. Never returned after being saved. */
    token: z.string().trim().min(8).max(500),
    catchUpIntervalMin: z.number().int().min(1).max(1440),
    alertAfterFailures: z.number().int().min(1).max(100),
    alertRecipients: z.array(z.email()).max(20),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "At least one field is required");
export type UpdateConnectorInput = z.infer<typeof updateConnectorSchema>;

export const ATTACHMENT_POLICIES = ["reference", "copy"] as const;

/** Origin of a form definition: discovered through the KoBo API, or imported from an XLSForm file (ADR-0023). */
export const FORM_SOURCES = ["kobo", "xlsform"] as const;
export type FormSource = (typeof FORM_SOURCES)[number];
/** `kobo_status` of a form imported from an XLSForm and not yet attached to a KoBo asset. */
export const KOBO_STATUS_OFFLINE = "offline";
/** Provisional `asset_uid` of an offline form: this prefix followed by the XLSForm `id_string` (letters, digits, `_`, `-`). */
export const OFFLINE_ASSET_PREFIX = "xlsform-";
export function isOfflineAssetUid(assetUid: string): boolean {
  return assetUid.startsWith(OFFLINE_ASSET_PREFIX);
}
/** Largest XLSForm file accepted by `POST /forms/import-xlsform` (bytes). */
export const XLSFORM_MAX_BYTES = 5 * 1024 * 1024;

// ---- Data quality (ADR-0019) ----------------------------------------------------------------------------------

export const QUALITY_RULE_KINDS = ["range", "required", "regex", "outlier"] as const;
export type QualityRuleKind = (typeof QUALITY_RULE_KINDS)[number];
/** |z| above which a numeric answer is an outlier when the rule gives no threshold. */
export const DEFAULT_OUTLIER_ZSCORE = 3;
/** Fewer earlier answers than this: no outlier judgement (the mean and deviation are not meaningful). */
export const OUTLIER_MIN_SAMPLE = 30;
/** Flags added by the quality metrics (the rules add `<kind>:<field>`). */
export const QUALITY_METRIC_FLAGS = { incomplete: "incomplete", duplicate: "duplicate_suspected" } as const;
/**
 * Quality flags that describe how a record was normalised rather than a problem with it (place found from the GPS point,
 * observation time taken from the submission time). Every other flag is an anomaly (Validation screen filter and counts).
 */
export const INFORMATIONAL_QUALITY_FLAGS: readonly string[] = ["location_from_point", "event_time_from_submission"];
export function isAnomalyFlag(flag: string): boolean {
  return !INFORMATIONAL_QUALITY_FLAGS.includes(flag);
}

function compilesAsRegExp(pattern: string): boolean {
  try {
    new RegExp(pattern, "u");
    return true;
  } catch {
    return false;
  }
}

/**
 * One validation rule of a form. `range`: numeric answer within [min, max] (a non-numeric answer fails); `required`:
 * answered; `regex`: text answer matches `pattern` (whole value, Unicode); `outlier`: numeric answer within `zscore`
 * standard deviations (default 3) of the form's recent usable answers. A missing answer fails only `required`.
 */
export const qualityRuleSchema = z
  .object({
    field: z.string().trim().min(1).max(300),
    kind: z.enum(QUALITY_RULE_KINDS),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    pattern: z.string().min(1).max(200).refine(compilesAsRegExp, "Invalid regular expression").optional(),
    zscore: z.number().positive().max(10).optional(),
  })
  .superRefine((r, ctx) => {
    if (r.kind === "range" && r.min === undefined && r.max === undefined) ctx.addIssue({ code: "custom", message: "A range needs min or max", path: ["min"] });
    if (r.min !== undefined && r.max !== undefined && r.min > r.max) ctx.addIssue({ code: "custom", message: "min is above max", path: ["max"] });
    if (r.kind === "regex" && !r.pattern) ctx.addIssue({ code: "custom", message: "A regex rule needs a pattern", path: ["pattern"] });
  });
export type QualityRule = z.infer<typeof qualityRuleSchema>;

/** Quality flag of a failed rule, e.g. `range:personnes`. */
export function ruleFlag(kind: QualityRuleKind, field: string): string {
  return `${kind}:${field}`;
}

/**
 * Where time, place and subject are found in a form. Every field reference is a question path; a question inside a
 * repeat group is read only through an explicit function: `count(<repeat path>)` (number of items),
 * `first(<path>)` (value in the first item) or `sum(<path>)` (sum of the numeric values of every item).
 */
export const normalisationConfigSchema = z.object({
  time: z
    .object({
      /** Question path holding the event date or datetime; falls back to end, start, then the submission time. */
      field: z.string().max(300).optional(),
      /** IANA zone applied to values without an offset. */
      timezone: z.string().max(60).default("Indian/Antananarivo"),
    })
    .default({ timezone: "Indian/Antananarivo" }),
  place: z
    .object({
      regionField: z.string().max(300).optional(),
      districtField: z.string().max(300).optional(),
      communeField: z.string().max(300).optional(),
      /** Single free-text or select field holding any administrative unit name or code. */
      labelField: z.string().max(300).optional(),
      geopointField: z.string().max(300).optional(),
      /** Field holding the monitoring site code or name. */
      siteField: z.string().max(300).optional(),
    })
    .default({}),
  subject: z
    .object({
      kind: z.enum(["individual", "household", "group", "aggregate"]).default("individual"),
      /**
       * Question holding the number of persons; 1 when absent. `sum(a, b, ...)` adds the numeric answers of several
       * questions (for a register that counts men, women, boys and girls in separate questions).
       */
      countField: z.string().max(1000).optional(),
      /** Attribute name -> question path (e.g. sex, ageGroup, nationality). Aggregated values only. */
      attributes: z.record(z.string().max(60), z.string().max(300)).default({}),
      /**
       * Head count per category for a group or aggregate record: dimension -> category -> question path (or
       * `sum(...)`), e.g. `{ sex: { male: "sum(men_enter, men_leave)", female: "..." } }`. Stored with the subject as
       * `_breakdowns`; numeric values only, never per-person data.
       */
      breakdowns: z.record(z.string().max(60), z.record(z.string().max(60), z.string().max(1000))).default({}),
    })
    .default({ kind: "individual", attributes: {}, breakdowns: {} }),
  /**
   * Decimals kept on every GPS answer (the configured `place.geopointField`, any geopoint-looking answer and KoBo's
   * `_geolocation`) before storage: 3 decimals is about 100 m, enough for point-in-polygon and for the map, not
   * enough to point at a house (R-NF-15). Absent: coordinates are stored as received.
   */
  geopointPrecision: z.number().int().min(0).max(6).optional(),
  /**
   * Personal data never stored (R-NF-15): question paths ("group/question") or bare question names, removed from the
   * payload before it is stored, at any depth (groups, repeat items). A bare name or a partial path matches every
   * question whose path ends with it.
   */
  excludeFields: z.array(z.string().trim().min(1).max(300)).max(200).default([]),
  /**
   * Questions whose answer counts for the completeness of a record (share answered, 0..1, ADR-0019). Absent: the
   * questions marked required in the synced XLSForm, outside repeats and without a `relevant` condition. `[]`: no
   * completeness is computed. Excluded questions (excludeFields) never count.
   */
  requiredFields: z.array(z.string().trim().min(1).max(300)).max(200).optional(),
  /**
   * Duplicate signature: question paths whose answers, with the event date and the place, identify one observation.
   * A record whose signature matches an earlier usable record of the project is flagged `duplicate_suspected`. Empty:
   * no duplicate detection. Every listed answer must be present for a signature to be computed.
   */
  duplicateKey: z.array(z.string().trim().min(1).max(300)).max(20).default([]),
  /** Validation rules evaluated at normalisation; each failure adds a quality flag `<kind>:<field>` (ADR-0019). */
  rules: z.array(qualityRuleSchema).max(100).default([]),
});
export type NormalisationConfig = z.infer<typeof normalisationConfigSchema>;

export const updateFormSchema = z
  .object({
    /** Maps the form to a project; null unmaps. Requires `form:map` on the project. */
    projectId: z.uuid().nullable(),
    attachmentsPolicy: z.enum(ATTACHMENT_POLICIES),
    normalisation: normalisationConfigSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "At least one field is required");

export const listFormsQuerySchema = z.object({
  projectId: z.uuid().optional(),
  mapped: z.stringbool().optional(),
  q: z.string().trim().max(100).optional(),
});

export const runCatchUpSchema = z.object({ mode: z.enum(["incremental", "full"]).default("incremental") });

export const listRunsQuerySchema = z.object({
  formId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  result: z.enum(["success", "duplicate", "failure", "quarantined", "ignored", "alert"]).optional(),
  source: z.enum(["webhook", "catchup", "schema_sync", "discovery", "reprocess", "manual", "connector"]).optional(),
  failuresOnly: z.stringbool().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * Reception state of a submission on the Data screen, derived from what ingestion stored. It is not a validation
 * state: the validation circuit lives on the batches (datasets) and is untouched by this list.
 */
export const SUBMISSION_LIST_STATES = ["received", "to_check", "unresolved", "duplicate", "error"] as const;
export type SubmissionListState = (typeof SUBMISSION_LIST_STATES)[number];

/** Order of the list: reception date (newest first by default) or KoBo number; submissions without a number come last. */
export const SUBMISSION_LIST_SORTS = ["received_desc", "received_asc", "reference_asc", "reference_desc"] as const;
export type SubmissionListSort = (typeof SUBMISSION_LIST_SORTS)[number];

const listDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
  }, "Not a calendar date");

export const listSubmissionsQuerySchema = z.object({
  projectId: z.uuid(),
  formId: z.uuid().optional(),
  siteId: z.uuid().optional(),
  state: z.enum(SUBMISSION_LIST_STATES).optional(),
  /** Start of the KoBo number or of the identifier, or part of the form name. */
  q: z.string().trim().min(1).max(80).optional(),
  /** Days the records count for (`observed_on`), both inclusive. */
  from: listDay.optional(),
  to: listDay.optional(),
  sort: z.enum(SUBMISSION_LIST_SORTS).default("received_desc"),
  limit: z.coerce.number().int().min(1).max(200).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});
