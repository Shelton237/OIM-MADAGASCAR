import { sql } from "drizzle-orm";
import { bigint, boolean, date, doublePrecision, integer, jsonb, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * Typed mirror of migrations 0020-0023, 0070, 0075, 0079 and 0080 (backend-ingestion). The SQL files are the source of truth (triggers,
 * partial indexes, partitioning); foreign keys are deliberately not repeated here.
 */

export const boundarySets = pgTable("boundary_sets", {
  id: uuid("id").primaryKey().defaultRandom(),
  countryId: uuid("country_id").notNull(),
  name: text("name").notNull(),
  source: text("source").notNull(),
  vintage: text("vintage").notNull(),
  licence: text("licence"),
  notes: text("notes"),
  isCurrent: boolean("is_current").notNull().default(false),
  importedBy: uuid("imported_by"),
  importedAt: timestamp("imported_at", { withTimezone: true }).notNull().defaultNow(),
});

export const adminUnits = pgTable("admin_units", {
  id: uuid("id").primaryKey().defaultRandom(),
  countryId: uuid("country_id").notNull(),
  level: text("level").notNull(),
  parentId: uuid("parent_id"),
  name: text("name").notNull(),
  nameKey: text("name_key").notNull(),
  nationalCode: text("national_code"),
  iomCode: text("iom_code"),
  dhis2OrgUnitId: text("dhis2_org_unit_id"),
  boundarySetId: uuid("boundary_set_id"),
  geometry: jsonb("geometry"),
  bbox: doublePrecision("bbox").array(),
  status: text("status").notNull().default("active"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sites = pgTable("sites", {
  id: uuid("id").primaryKey().defaultRandom(),
  countryId: uuid("country_id").notNull(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  nameKey: text("name_key").notNull(),
  type: text("type").notNull().default("other"),
  latitude: doublePrecision("latitude").notNull(),
  longitude: doublePrecision("longitude").notNull(),
  unitId: uuid("unit_id"),
  unitAssignment: text("unit_assignment").notNull().default("none"),
  iomCode: text("iom_code"),
  dhis2OrgUnitId: text("dhis2_org_unit_id"),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const locationAliases = pgTable("location_aliases", {
  id: uuid("id").primaryKey().defaultRandom(),
  countryId: uuid("country_id").notNull(),
  unitId: uuid("unit_id"),
  siteId: uuid("site_id"),
  alias: text("alias").notNull(),
  aliasKey: text("alias_key").notNull(),
  source: text("source").notNull().default("manual"),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const koboConnectors = pgTable("kobo_connectors", {
  countryId: uuid("country_id").primaryKey(),
  baseUrl: text("base_url"),
  tokenEncrypted: text("token_encrypted"),
  tokenLast4: text("token_last4"),
  webhookSecretHash: text("webhook_secret_hash"),
  webhookSecretLast4: text("webhook_secret_last4"),
  catchUpIntervalMin: integer("catch_up_interval_min").notNull().default(15),
  alertAfterFailures: integer("alert_after_failures").notNull().default(3),
  alertRecipients: text("alert_recipients").array().notNull().default([]),
  authStatus: text("auth_status").notNull().default("unconfigured"),
  lastError: text("last_error"),
  lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  alertedAt: timestamp("alerted_at", { withTimezone: true }),
  lastWebhookAt: timestamp("last_webhook_at", { withTimezone: true }),
  lastCatchupAt: timestamp("last_catchup_at", { withTimezone: true }),
  /** Period of the reconciliation with KoBo (deletions, edits, validation status), 60-10080 min (0070). */
  reconcileIntervalMin: integer("reconcile_interval_min").notNull().default(1440),
  updatedBy: uuid("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const forms = pgTable("forms", {
  id: uuid("id").primaryKey().defaultRandom(),
  countryId: uuid("country_id").notNull(),
  assetUid: text("asset_uid").notNull(),
  xformIdString: text("xform_id_string"),
  name: text("name").notNull(),
  projectId: uuid("project_id"),
  koboStatus: text("kobo_status").notNull().default("unknown"),
  attachmentsPolicy: text("attachments_policy").notNull().default("reference"),
  normalisation: jsonb("normalisation").notNull().default({}),
  currentVersionId: uuid("current_version_id"),
  catchUpCursor: timestamp("catch_up_cursor", { withTimezone: true }),
  /** Set while a full pass is in progress: the point it resumes from (0070). */
  catchUpBackfillCursor: timestamp("catch_up_backfill_cursor", { withTimezone: true }),
  /** Last KoBo-side failure of this form; drives the per-form backoff of scheduled runs (0070). */
  catchUpFailedAt: timestamp("catch_up_failed_at", { withTimezone: true }),
  lastReconciledAt: timestamp("last_reconciled_at", { withTimezone: true }),
  lastCatchupAt: timestamp("last_catchup_at", { withTimezone: true }),
  lastSubmissionAt: timestamp("last_submission_at", { withTimezone: true }),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  alertedAt: timestamp("alerted_at", { withTimezone: true }),
  lastError: text("last_error"),
  /** 'kobo' (discovered through the API) or 'xlsform' (imported file before the KoBo account existed, 0080). */
  source: text("source").notNull().default("kobo"),
  /** `settings.id_string` of the imported XLSForm: the key matching the KoBo asset later (0080). */
  xlsformIdString: text("xlsform_id_string"),
  /** When an imported form was attached to its real KoBo asset; NULL while offline (0080). */
  attachedAt: timestamp("attached_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const formVersions = pgTable("form_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  formId: uuid("form_id").notNull(),
  versionNumber: integer("version_number").notNull(),
  koboVersionId: text("kobo_version_id").notNull(),
  content: jsonb("content").notNull(),
  contentHash: text("content_hash").notNull(),
  fieldCount: integer("field_count").notNull().default(0),
  changes: jsonb("changes"),
  status: text("status").notNull().default("active"),
  deployedAt: timestamp("deployed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
});

export const formFields = pgTable("form_fields", {
  id: uuid("id").primaryKey().defaultRandom(),
  formVersionId: uuid("form_version_id").notNull(),
  path: text("path").notNull(),
  name: text("name").notNull(),
  kind: text("kind").notNull(),
  type: text("type").notNull(),
  dataType: text("data_type").notNull(),
  label: jsonb("label").notNull().default({}),
  required: boolean("required").notNull().default(false),
  choiceList: text("choice_list"),
  parentPath: text("parent_path"),
  repeatPath: text("repeat_path"),
  position: integer("position").notNull(),
});

export const formChoices = pgTable("form_choices", {
  id: uuid("id").primaryKey().defaultRandom(),
  formVersionId: uuid("form_version_id").notNull(),
  listName: text("list_name").notNull(),
  name: text("name").notNull(),
  label: jsonb("label").notNull().default({}),
  position: integer("position").notNull(),
});

export const submissionKeys = pgTable("submission_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  koboUuid: uuid("kobo_uuid").notNull(),
  submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** Revision lookup without probing the submissions partitions (0070). */
  formId: uuid("form_id"),
  rootUuid: uuid("root_uuid"),
  koboId: bigint("kobo_id", { mode: "number" }),
  /** Duplicate signature: sha256 of project, configured answers, event date and place (0075). */
  duplicateKey: text("duplicate_key"),
});

/** Partitioned by month of `submitted_at` in SQL; the primary key is (id, submitted_at). */
export const submissions = pgTable("submissions", {
  id: uuid("id").notNull(),
  koboUuid: uuid("kobo_uuid").notNull(),
  koboId: bigint("kobo_id", { mode: "number" }),
  rootUuid: uuid("root_uuid"),
  countryId: uuid("country_id").notNull(),
  projectId: uuid("project_id"),
  formId: uuid("form_id").notNull(),
  formVersionId: uuid("form_version_id"),
  koboVersion: text("kobo_version"),
  versionExact: boolean("version_exact").notNull().default(true),
  submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
  collectedBy: text("collected_by"),
  receivedVia: text("received_via").notNull(),
  payload: jsonb("payload").notNull(),
  payloadSha256: text("payload_sha256").notNull(),
  attachments: jsonb("attachments").notNull().default([]),
  normalisationStatus: text("normalisation_status").notNull().default("ok"),
  normalisationError: text("normalisation_error"),
  normalisationVersion: integer("normalisation_version").notNull().default(1),
  qualityFlags: text("quality_flags").array().notNull().default([]),
  eventAt: timestamp("event_at", { withTimezone: true }),
  eventDate: date("event_date"),
  locationStatus: text("location_status").notNull().default("missing"),
  locationKey: text("location_key"),
  locationLabel: text("location_label"),
  unitId: uuid("unit_id"),
  unitLevel: text("unit_level"),
  siteId: uuid("site_id"),
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  subjectKind: text("subject_kind"),
  subjectCount: integer("subject_count"),
  subject: jsonb("subject"),
  ingestedAt: timestamp("ingested_at", { withTimezone: true }).notNull().defaultNow(),
  normalisedAt: timestamp("normalised_at", { withTimezone: true }),
  // Lifecycle (0070): KoBo edits, deletions and validation status.
  deprecatedUuid: uuid("deprecated_uuid"),
  koboLastEditedAt: timestamp("kobo_last_edited_at", { withTimezone: true }),
  supersededBy: uuid("superseded_by"),
  supersededAt: timestamp("superseded_at", { withTimezone: true }),
  koboDeletedAt: timestamp("kobo_deleted_at", { withTimezone: true }),
  validationStatus: text("validation_status"),
  lifecycleChangedAt: timestamp("lifecycle_changed_at", { withTimezone: true }),
  // Read path (0079): day the record counts for, computed by PostgreSQL (never written by the application).
  observedOn: date("observed_on").generatedAlwaysAs(sql`COALESCE(event_date, (submitted_at AT TIME ZONE 'Indian/Antananarivo')::date)`),
  // Quality metrics (0075): delay in hours, share of required questions answered, earlier submission with the same signature.
  delayHours: numeric("delay_hours", { precision: 10, scale: 2 }),
  completeness: numeric("completeness", { precision: 5, scale: 4 }),
  duplicateOf: uuid("duplicate_of"),
});

export const locationQuarantine = pgTable("location_quarantine", {
  id: uuid("id").primaryKey().defaultRandom(),
  countryId: uuid("country_id").notNull(),
  locationKey: text("location_key").notNull(),
  label: text("label").notNull(),
  parts: jsonb("parts").notNull().default({}),
  levelHint: text("level_hint"),
  projectIds: uuid("project_ids").array().notNull().default([]),
  formIds: uuid("form_ids").array().notNull().default([]),
  occurrences: integer("occurrences").notNull().default(0),
  status: text("status").notNull().default("open"),
  reason: text("reason").notNull().default("no_match"),
  resolvedUnitId: uuid("resolved_unit_id"),
  resolvedBy: uuid("resolved_by"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  reintegratedCount: integer("reintegrated_count").notNull().default(0),
  firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
});

export const ingestionLogs = pgTable("ingestion_logs", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  countryId: uuid("country_id").notNull(),
  formId: uuid("form_id"),
  koboUuid: uuid("kobo_uuid"),
  source: text("source").notNull(),
  result: text("result").notNull(),
  error: text("error"),
  errorCode: text("error_code"),
  retryCount: integer("retry_count").notNull().default(0),
  details: jsonb("details"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type AdminUnitRow = typeof adminUnits.$inferSelect;
export type SiteRow = typeof sites.$inferSelect;
export type FormRow = typeof forms.$inferSelect;
export type FormVersionRow = typeof formVersions.$inferSelect;
export type KoboConnectorRow = typeof koboConnectors.$inferSelect;
export type LocationQuarantineRow = typeof locationQuarantine.$inferSelect;
export type IngestionLogRow = typeof ingestionLogs.$inferSelect;
