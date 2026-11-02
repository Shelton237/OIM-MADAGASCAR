import type { AiContext } from "@mdp/shared";
import {
  bigint,
  boolean,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { countries, projects, users } from "./schema";

/** Typed mirror of migrations 0060, 0061, 0073, 0076 and 0085 (integrations area, owner workflow-reports). */

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const reportTemplates = pgTable(
  "report_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countryId: uuid("country_id").notNull().references(() => countries.id),
    name: text("name").notNull(),
    format: text("format").notNull(),
    version: integer("version").notNull().default(1),
    content: bytea("content").notNull(),
    sha256: text("sha256").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    placeholders: jsonb("placeholders").notNull().default([]),
    active: boolean("active").notNull().default(true),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("report_templates_name_version_uq").on(t.countryId, t.name, t.version)],
);

export const projectReportSettings = pgTable("project_report_settings", {
  projectId: uuid("project_id").primaryKey().references(() => projects.id, { onDelete: "cascade" }),
  aiEnabled: boolean("ai_enabled").notNull().default(false),
  /** { fr?, en?, mg?, examples? }: context appended to the AI system prompt (0073; Malagasy and examples: ADR-0030, same JSON column). */
  aiContext: jsonb("ai_context").$type<AiContext>(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const aiProviders = pgTable("ai_providers", {
  countryId: uuid("country_id").primaryKey().references(() => countries.id),
  endpoint: text("endpoint").notNull(),
  model: text("model").notNull(),
  /** openai_chat | azure_openai | anthropic (0073). */
  protocol: text("protocol").notNull().default("openai_chat"),
  apiKeyEncrypted: text("api_key_encrypted"),
  apiKeyHint: text("api_key_hint"),
  timeoutSeconds: integer("timeout_seconds").notNull().default(60),
  apiVersion: text("api_version"),
  maxOutputTokens: integer("max_output_tokens").notNull().default(2000),
  temperature: real("temperature").notNull().default(0.2),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const reports = pgTable(
  "reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countryId: uuid("country_id").notNull().references(() => countries.id),
    projectId: uuid("project_id").notNull().references(() => projects.id),
    templateId: uuid("template_id").notNull().references(() => reportTemplates.id),
    title: text("title").notNull(),
    parameters: jsonb("parameters").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    /** Schedule, trigger on publication, recipients and formats (0076); null = not distributed. */
    distribution: jsonb("distribution"),
    nextRunAt: ts("next_run_at"),
    lastScheduledAt: ts("last_scheduled_at"),
    /** Last batch publication taken into account by the on-publish trigger (0076). */
    publishWatermark: ts("publish_watermark"),
  },
  (t) => [index("reports_project_idx").on(t.projectId, t.createdAt)],
);

export const reportRuns = pgTable(
  "report_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reportId: uuid("report_id").notNull().references(() => reports.id, { onDelete: "cascade" }),
    versionNo: integer("version_no").notNull(),
    templateId: uuid("template_id").notNull().references(() => reportTemplates.id),
    templateSha256: text("template_sha256").notNull(),
    parameters: jsonb("parameters").notNull(),
    includePendingDrafts: boolean("include_pending_drafts").notNull().default(false),
    dataState: jsonb("data_state"),
    status: text("status").notNull().default("queued"),
    file: bytea("file"),
    fileName: text("file_name"),
    fileSha256: text("file_sha256"),
    fileSize: integer("file_size"),
    warnings: jsonb("warnings").notNull().default([]),
    aiDraftIds: jsonb("ai_draft_ids").notNull().default([]),
    error: text("error"),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
    /** Optional PDF copy (0076). */
    pdfRequested: boolean("pdf_requested").notNull().default(false),
    pdfFile: bytea("pdf_file"),
    pdfFileName: text("pdf_file_name"),
    pdfSha256: text("pdf_sha256"),
    /** Delivery the version was generated for (0076); the foreign key is declared in SQL. */
    deliveryId: uuid("delivery_id"),
  },
  (t) => [uniqueIndex("report_runs_version_uq").on(t.reportId, t.versionNo)],
);

export const reportDeliveries = pgTable(
  "report_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countryId: uuid("country_id").notNull().references(() => countries.id),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    reportId: uuid("report_id").notNull().references(() => reports.id, { onDelete: "cascade" }),
    /** manual | scheduled | on_publish */
    trigger: text("trigger").notNull(),
    period: jsonb("period").notNull(),
    periodKey: text("period_key").notNull(),
    recipients: jsonb("recipients").$type<string[]>().notNull().default([]),
    formats: text("formats").array().notNull(),
    runIds: uuid("run_ids").array().notNull().default([]),
    /** queued | generating | retry_wait | sent | blocked | failed */
    status: text("status").notNull().default("queued"),
    reason: text("reason"),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
    files: jsonb("files").$type<{ name: string; format: string; sha256: string; size: number }[]>().notNull().default([]),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
  },
  (t) => [index("report_deliveries_report_idx").on(t.reportId, t.createdAt)],
);

export const aiPayloadLogs = pgTable("ai_payload_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  countryId: uuid("country_id").notNull().references(() => countries.id),
  projectId: uuid("project_id").notNull().references(() => projects.id),
  reportId: uuid("report_id").references(() => reports.id, { onDelete: "set null" }),
  requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
  endpoint: text("endpoint").notNull(),
  model: text("model").notNull(),
  payload: jsonb("payload").notNull(),
  payloadSha256: text("payload_sha256").notNull(),
  status: text("status").notNull().default("sending"),
  responseText: text("response_text"),
  error: text("error"),
  protocol: text("protocol"),
  systemPrompt: text("system_prompt"),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  attempts: integer("attempts"),
  latencyMs: integer("latency_ms"),
  createdAt: ts("created_at").notNull().defaultNow(),
  completedAt: ts("completed_at"),
});

export const reportAiDrafts = pgTable("report_ai_drafts", {
  id: uuid("id").primaryKey().defaultRandom(),
  reportId: uuid("report_id").notNull().references(() => reports.id, { onDelete: "cascade" }),
  sectionKey: text("section_key").notNull(),
  text: text("text").notNull(),
  originalText: text("original_text").notNull(),
  status: text("status").notNull().default("pending"),
  payloadLogId: uuid("payload_log_id").references(() => aiPayloadLogs.id, { onDelete: "set null" }),
  model: text("model").notNull(),
  /** Number check of the text: { unverifiedNumbers } (0073). */
  checks: jsonb("checks").$type<{ unverifiedNumbers: string[] }>(),
  createdAt: ts("created_at").notNull().defaultNow(),
  reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
  reviewedAt: ts("reviewed_at"),
});

export const exportTargets = pgTable(
  "export_targets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countryId: uuid("country_id").notNull().references(() => countries.id),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    config: jsonb("config").notNull().default({}),
    secretEncrypted: text("secret_encrypted"),
    secretHint: text("secret_hint"),
    exportableStates: text("exportable_states").array().notNull(),
    trigger: text("trigger").notNull().default("manual"),
    schedule: jsonb("schedule"),
    nextRunAt: ts("next_run_at"),
    lastScheduledAt: ts("last_scheduled_at"),
    enabled: boolean("enabled").notNull().default(true),
    liveEnabled: boolean("live_enabled").notNull().default(false),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("export_targets_name_uq").on(t.countryId, t.name)],
);

export const exportMappings = pgTable(
  "export_mappings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetId: uuid("target_id").notNull().references(() => exportTargets.id, { onDelete: "cascade" }),
    indicatorCode: text("indicator_code").notNull(),
    targetElement: text("target_element").notNull(),
    targetOptions: jsonb("target_options").notNull().default({}),
    transform: jsonb("transform").notNull().default({ scale: 1, integer: false }),
    enabled: boolean("enabled").notNull().default(true),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("export_mappings_uq").on(t.targetId, t.indicatorCode)],
);

export const exportUnitMappings = pgTable(
  "export_unit_mappings",
  {
    targetId: uuid("target_id").notNull().references(() => exportTargets.id, { onDelete: "cascade" }),
    unitCode: text("unit_code").notNull(),
    targetUnit: text("target_unit").notNull(),
  },
  (t) => [primaryKey({ columns: [t.targetId, t.unitCode] })],
);

export const exportJobs = pgTable(
  "export_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countryId: uuid("country_id").notNull().references(() => countries.id),
    targetId: uuid("target_id").notNull().references(() => exportTargets.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id),
    trigger: text("trigger").notNull().default("manual"),
    mode: text("mode").notNull(),
    scope: jsonb("scope").notNull(),
    status: text("status").notNull().default("queued"),
    idempotencyKey: text("idempotency_key").notNull(),
    retryOf: uuid("retry_of"),
    payload: jsonb("payload"),
    payloadSha256: text("payload_sha256"),
    rowCount: integer("row_count"),
    excludedCount: integer("excluded_count").notNull().default(0),
    summary: jsonb("summary"),
    artifact: bytea("artifact"),
    artifactName: text("artifact_name"),
    artifactType: text("artifact_type"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
    error: text("error"),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
  },
  (t) => [index("export_jobs_target_idx").on(t.targetId, t.createdAt)],
);

export const exportLedger = pgTable(
  "export_ledger",
  {
    targetId: uuid("target_id").notNull().references(() => exportTargets.id, { onDelete: "cascade" }),
    pointKey: text("point_key").notNull(),
    valueHash: text("value_hash").notNull(),
    lastJobId: uuid("last_job_id"),
    sentAt: ts("sent_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.targetId, t.pointKey] })],
);

/** Partner tokens of the validated data feed (migration 0085, ADR-0029). The token is stored hashed only. */
export const feedTokens = pgTable(
  "feed_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countryId: uuid("country_id").notNull().references(() => countries.id),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    tokenSha256: text("token_sha256").notNull(),
    tokenHint: text("token_hint").notNull(),
    scope: jsonb("scope").notNull().default({}),
    expiresAt: ts("expires_at"),
    revokedAt: ts("revoked_at"),
    revokedBy: uuid("revoked_by").references(() => users.id, { onDelete: "set null" }),
    lastAccessAt: ts("last_access_at"),
    requestCount: bigint("request_count", { mode: "number" }).notNull().default(0),
    rowCount: bigint("row_count", { mode: "number" }).notNull().default(0),
    auditDay: date("audit_day"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("feed_tokens_sha_uq").on(t.tokenSha256), index("feed_tokens_project_idx").on(t.projectId, t.createdAt)],
);

export const feedAccessLog = pgTable(
  "feed_access_log",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    tokenId: uuid("token_id").notNull().references(() => feedTokens.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    accessedAt: ts("accessed_at").notNull().defaultNow(),
    collection: text("collection").notNull(),
    format: text("format").notNull(),
    period: jsonb("period"),
    status: integer("status").notNull(),
    rowCount: integer("row_count").notNull().default(0),
    durationMs: integer("duration_ms").notNull().default(0),
    ip: text("ip"),
  },
  (t) => [index("feed_access_log_token_idx").on(t.tokenId, t.accessedAt)],
);

export type ReportTemplateRow = typeof reportTemplates.$inferSelect;
export type ReportRow = typeof reports.$inferSelect;
export type ReportRunRow = typeof reportRuns.$inferSelect;
export type ReportDeliveryRow = typeof reportDeliveries.$inferSelect;
export type ReportAiDraftRow = typeof reportAiDrafts.$inferSelect;
export type AiPayloadLogRow = typeof aiPayloadLogs.$inferSelect;
export type AiProviderRow = typeof aiProviders.$inferSelect;
export type ExportTargetRow = typeof exportTargets.$inferSelect;
export type ExportMappingRow = typeof exportMappings.$inferSelect;
export type ExportJobRow = typeof exportJobs.$inferSelect;
export type FeedTokenRow = typeof feedTokens.$inferSelect;
export type FeedAccessLogRow = typeof feedAccessLog.$inferSelect;
