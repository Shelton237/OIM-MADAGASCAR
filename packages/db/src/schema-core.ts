import { sql } from "drizzle-orm";
import { bigint, boolean, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { DatasetState, TransitionRule } from "@mdp/shared";
import { countries, projects, users } from "./schema";

/** Typed mirror of migrations 0002-0005, 0072 and 0075 (backend-core workflow tables). The SQL files are the source of truth. */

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
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.event, t.channel] })],
);

export const notificationOutbox = pgTable(
  "notification_outbox",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    countryId: uuid("country_id").notNull().references(() => countries.id),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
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
  },
  (t) => [index("notification_outbox_pending_idx").on(t.nextAttemptAt)],
);

export type DatasetRow = typeof datasets.$inferSelect;
export type DatasetSnapshotRow = typeof datasetSnapshots.$inferSelect;
export type CommentRow = typeof comments.$inferSelect;
export type WorkflowConfigRow = typeof workflowConfigs.$inferSelect;
export type NotificationOutboxRow = typeof notificationOutbox.$inferSelect;
