import { sql } from "drizzle-orm";
import { bigint, boolean, date, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { DatasetState, RegionalMode, TransitionRule } from "@mdp/shared";
import { countries, projects, users } from "./schema";

/** Typed mirror of migrations 0002-0005, 0072, 0075 and 0077 (workflow and notification tables). The SQL files are the source of truth. */

export const datasets = pgTable(
  "datasets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countryId: uuid("country_id").notNull().references(() => countries.id),
    projectId: uuid("project_id").notNull().references(() => projects.id),
    code: text("code").notNull(),
    name: text("name").notNull(),
    periodLabel: text("period_label"),
    periodStart: date("period_start"),
    periodEnd: date("period_end"),
    state: text("state").$type<DatasetState>().notNull().default("ingested"),
    stateChangedAt: timestamp("state_changed_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
    note: text("note"),
    lastAction: text("last_action"),
    lastActionAt: timestamp("last_action_at", { withTimezone: true }),
    lastActionBy: uuid("last_action_by").references(() => users.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Grouping key of a batch created by the batching rule (0072); null for manual and demo datasets. */
    batchKey: text("batch_key"),
    /** 1 for the first batch of a key, 2, 3... for follow-up batches of late arrivals. */
    batchSeq: integer("batch_seq"),
    /** Set while validated / published: when the composition was frozen (0075, ADR-0019). */
    frozenAt: timestamp("frozen_at", { withTimezone: true }),
    /** sha256 of the last composition snapshot (0075). */
    compositionSha256: text("composition_sha256"),
    /** A change of a submission reopened the batch after validation; cleared by the next snapshot (0075). */
    changedAfterValidationAt: timestamp("changed_after_validation_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("datasets_project_code_uq").on(t.projectId, t.code),
    index("datasets_project_state_idx").on(t.projectId, t.state),
    uniqueIndex("datasets_batch_uq").on(t.projectId, t.batchKey, t.batchSeq).where(sql`batch_key IS NOT NULL`),
  ],
);

export const datasetSubmissions = pgTable(
  "dataset_submissions",
  {
    datasetId: uuid("dataset_id").notNull().references(() => datasets.id),
    // No foreign key until the submissions table exists (backend-ingestion).
    submissionId: uuid("submission_id").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
    addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [primaryKey({ columns: [t.datasetId, t.submissionId] }), uniqueIndex("dataset_submissions_submission_uq").on(t.submissionId)],
);

/** Frozen composition of a batch when it is validated or published (0075, ADR-0019). Written by ./snapshots.ts only. */
export const datasetSnapshots = pgTable(
  "dataset_snapshots",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    datasetId: uuid("dataset_id").notNull().references(() => datasets.id, { onDelete: "cascade" }),
    countryId: uuid("country_id").notNull().references(() => countries.id),
    projectId: uuid("project_id").notNull().references(() => projects.id),
    state: text("state").$type<DatasetState>().notNull(),
    submissionCount: integer("submission_count").notNull(),
    submissionIds: uuid("submission_ids").array().notNull(),
    sha256: text("sha256").notNull(),
    trigger: text("trigger").$type<"transition" | "backfill" | "demo">().notNull().default("transition"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("dataset_snapshots_dataset_idx").on(t.datasetId, t.createdAt)],
);

export const comments = pgTable(
  "comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countryId: uuid("country_id").notNull().references(() => countries.id),
    projectId: uuid("project_id").notNull().references(() => projects.id),
    datasetId: uuid("dataset_id").notNull().references(() => datasets.id),
    parentId: uuid("parent_id"),
    level: text("level").$type<"dataset" | "record" | "field">().notNull(),
    submissionId: uuid("submission_id"),
    fieldName: text("field_name"),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    mentions: uuid("mentions").array().notNull().default(sql`'{}'::uuid[]`),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("comments_dataset_idx").on(t.datasetId, t.createdAt)],
);

export const workflowConfigs = pgTable("workflow_configs", {
  projectId: uuid("project_id").primaryKey().references(() => projects.id, { onDelete: "cascade" }),
  countryId: uuid("country_id").notNull().references(() => countries.id),
  transitions: jsonb("transitions").$type<TransitionRule[]>().notNull(),
  exportableStates: jsonb("exportable_states").$type<DatasetState[]>().notNull(),
  blockOnOpenThreads: boolean("block_on_open_threads").notNull().default(false),
  // Three-level circuit options (0082, ADR-0025).
  levels: integer("levels").notNull().default(3),
  fourEyes: boolean("four_eyes").notNull().default(true),
  regionalMode: text("regional_mode").$type<RegionalMode>().notNull().default("in_platform"),
  reportsRequireValidated: boolean("reports_require_validated").notNull().default(true),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Batching rule per project (0072); the JSON is validated by batchingRuleSchema (./batching.ts). */
export const datasetBatchingRules = pgTable("dataset_batching_rules", {
  projectId: uuid("project_id").primaryKey().references(() => projects.id, { onDelete: "cascade" }),
  countryId: uuid("country_id").notNull().references(() => countries.id),
  rule: jsonb("rule").notNull(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    channel: text("channel").notNull().default("email"),
    enabled: boolean("enabled").notNull(),
    /** 0077: immediate | hourly | daily (digest of non-critical messages). */
    digest: text("digest").notNull().default("immediate"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.event, t.channel] })],
);

/** Single outbox of the notification gateway (0005, extended by 0077; ADR-0021). */
export const notificationOutbox = pgTable(
  "notification_outbox",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    countryId: uuid("country_id").notNull().references(() => countries.id),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    /** Platform user; null for an external recipient (`recipientContact`). */
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    channel: text("channel").notNull().default("email"),
    event: text("event").notNull(),
    datasetId: uuid("dataset_id").references(() => datasets.id, { onDelete: "set null" }),
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    source: text("source").notNull().default("workflow"),
    priority: text("priority").notNull().default("normal"),
    dedupeKey: text("dedupe_key"),
    recipientContact: jsonb("recipient_contact"),
    alertId: uuid("alert_id"),
    channelId: uuid("channel_id"),
    digest: text("digest"),
    fallbackOf: bigint("fallback_of", { mode: "number" }),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    providerMessageId: text("provider_message_id"),
    providerStatus: text("provider_status"),
    costUnits: numeric("cost_units"),
  },
  (t) => [index("notification_outbox_pending_idx").on(t.nextAttemptAt), uniqueIndex("notification_outbox_dedupe_uq").on(t.dedupeKey)],
);

export type DatasetRow = typeof datasets.$inferSelect;
export type DatasetSnapshotRow = typeof datasetSnapshots.$inferSelect;
export type CommentRow = typeof comments.$inferSelect;
export type WorkflowConfigRow = typeof workflowConfigs.$inferSelect;
export type NotificationOutboxRow = typeof notificationOutbox.$inferSelect;

/** Notification channels configured per country (0077). Secrets are encrypted JSON; settings never hold a secret. */
export const notificationChannels = pgTable("notification_channels", {
  id: uuid("id").primaryKey().defaultRandom(),
  countryId: uuid("country_id").notNull().references(() => countries.id),
  channel: text("channel").notNull(),
  provider: text("provider").notNull(),
  name: text("name").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  secretEncrypted: text("secret_encrypted"),
  secretHints: jsonb("secret_hints").$type<Record<string, string>>().notNull().default({}),
  monthlyCapUnits: numeric("monthly_cap_units"),
  quietHours: jsonb("quiet_hours"),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
export type NotificationChannelRow = typeof notificationChannels.$inferSelect;

export const notificationSettings = pgTable("notification_settings", {
  countryId: uuid("country_id").primaryKey().references(() => countries.id),
  escalationMinutes: integer("escalation_minutes"),
  digestHour: integer("digest_hour").notNull().default(7),
  timezone: text("timezone").notNull().default("Indian/Antananarivo"),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Phone contacts (0077): personal data, encrypted at rest, deletable. */
export const userContacts = pgTable(
  "user_contacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    addressEncrypted: text("address_encrypted"),
    addressHint: text("address_hint"),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    consentAt: timestamp("consent_at", { withTimezone: true }),
    consentSource: text("consent_source"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    codeHash: text("code_hash"),
    codeExpiresAt: timestamp("code_expires_at", { withTimezone: true }),
    codeAttempts: integer("code_attempts").notNull().default(0),
    codeSentAt: timestamp("code_sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("user_contacts_user_channel_uq").on(t.userId, t.channel)],
);
export type UserContactRow = typeof userContacts.$inferSelect;

export const notificationDeliveries = pgTable("notification_deliveries", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  outboxId: bigint("outbox_id", { mode: "number" }).notNull(),
  channel: text("channel").notNull(),
  provider: text("provider").notNull(),
  providerMessageId: text("provider_message_id").notNull(),
  status: text("status").notNull(),
  errorCode: text("error_code"),
  occurredAt: timestamp("occurred_at", { withTimezone: true }),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
});

export const notificationAckTokens = pgTable("notification_ack_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  alertId: uuid("alert_id").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  outboxId: bigint("outbox_id", { mode: "number" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
});
