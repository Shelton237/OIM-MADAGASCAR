import { bigint, boolean, date, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { countries, projects, users } from "./schema";

/**
 * Typed mirror of migrations 0040-0044 (analytics area, owner backend-analytics). The SQL migrations are the
 * source of truth (expression indexes, triggers); the analytics services use parameterised SQL.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const indicators = pgTable(
  "indicators",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countryId: uuid("country_id").notNull().references(() => countries.id),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    name: jsonb("name").notNull(),
    description: jsonb("description"),
    unit: jsonb("unit"),
    formKey: text("form_key"),
    kind: text("kind").notNull(),
    definition: jsonb("definition").notNull(),
    classification: jsonb("classification").notNull(),
    display: jsonb("display").notNull(),
    drilldownFields: text("drilldown_fields").array().notNull(),
    status: text("status").notNull().default("active"),
    version: integer("version").notNull().default(1),
    rebuildPending: boolean("rebuild_pending").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("indicators_project_status_idx").on(t.projectId, t.status)],
);

export const indicatorAggregates = pgTable("indicator_aggregates", {
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  indicatorId: uuid("indicator_id").notNull().references(() => indicators.id, { onDelete: "cascade" }),
  grain: text("grain").notNull(),
  periodStart: date("period_start").notNull(),
  unitLevel: text("unit_level").notNull(),
  unitId: uuid("unit_id"),
  siteId: uuid("site_id"),
  state: text("state").notNull(),
  category: text("category").notNull().default(""),
  value: numeric("value").notNull(),
  denominator: numeric("denominator"),
  nRecords: integer("n_records").notNull(),
});

export const indicatorRuns = pgTable("indicator_runs", {
  indicatorId: uuid("indicator_id").primaryKey().references(() => indicators.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  computedAt: ts("computed_at").notNull(),
  changedAt: ts("changed_at"),
  lastFullRebuildAt: ts("last_full_rebuild_at"),
  definitionVersion: integer("definition_version").notNull(),
});

export const analyticsState = pgTable(
  "analytics_state",
  {
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.key] })],
);

/** Days a submission left (other day, project or form, or no longer usable), written by a trigger (migration 0087). */
export const analyticsMovedDays = pgTable(
  "analytics_moved_days",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedByDefaultAsIdentity(),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    formId: uuid("form_id").notNull(),
    day: date("day").notNull(),
    movedAt: ts("moved_at").notNull().defaultNow(),
  },
  (t) => [index("analytics_moved_days_project_idx").on(t.projectId, t.movedAt)],
);

export const thresholds = pgTable("thresholds", {
  id: uuid("id").primaryKey().defaultRandom(),
  countryId: uuid("country_id").notNull().references(() => countries.id),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  indicatorId: uuid("indicator_id").notNull().references(() => indicators.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  rule: jsonb("rule").notNull(),
  targetLevel: text("target_level").notNull(),
  targetIds: uuid("target_ids").array(),
  overrides: jsonb("overrides").notNull(),
  severity: text("severity").notNull().default("warning"),
  minRepeatMinutes: integer("min_repeat_minutes").notNull().default(1440),
  recipients: jsonb("recipients").notNull(),
  states: text("states").array().notNull(),
  enabled: boolean("enabled").notNull().default(true),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const alerts = pgTable("alerts", {
  id: uuid("id").primaryKey().defaultRandom(),
  countryId: uuid("country_id").notNull().references(() => countries.id),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  thresholdId: uuid("threshold_id").notNull().references(() => thresholds.id, { onDelete: "cascade" }),
  indicatorId: uuid("indicator_id").notNull().references(() => indicators.id, { onDelete: "cascade" }),
  severity: text("severity").notNull(),
  status: text("status").notNull().default("open"),
  unitLevel: text("unit_level").notNull(),
  unitId: uuid("unit_id"),
  siteId: uuid("site_id"),
  targetName: text("target_name"),
  ruleType: text("rule_type").notNull(),
  value: numeric("value"),
  baseline: numeric("baseline"),
  changePct: numeric("change_pct"),
  windowStart: date("window_start").notNull(),
  windowEnd: date("window_end").notNull(),
  raisedAt: ts("raised_at").notNull().defaultNow(),
  lastEvaluatedAt: ts("last_evaluated_at").notNull().defaultNow(),
  lastNotifiedAt: ts("last_notified_at"),
  acknowledgedAt: ts("acknowledged_at"),
  acknowledgedBy: uuid("acknowledged_by").references(() => users.id, { onDelete: "set null" }),
  acknowledgeNote: text("acknowledge_note"),
  resolvedAt: ts("resolved_at"),
  /** 0077: an unacknowledged critical alert was escalated to the project managers (notification gateway). */
  escalatedAt: ts("escalated_at"),
});

export const alertEvents = pgTable("alert_events", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  alertId: uuid("alert_id").notNull().references(() => alerts.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  at: ts("at").notNull().defaultNow(),
  actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
  data: jsonb("data").notNull(),
});

/** Read-only history since 0077 (pending rows moved to notification_outbox; INSERT and UPDATE are rejected). */
export const alertNotifications = pgTable("alert_notifications", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  alertId: uuid("alert_id").notNull().references(() => alerts.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  channel: text("channel").notNull(),
  address: text("address").notNull(),
  kind: text("kind").notNull().default("raised"),
  payload: jsonb("payload").notNull(),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  lastError: text("last_error"),
  nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
  createdAt: ts("created_at").notNull().defaultNow(),
  sentAt: ts("sent_at"),
});

export const dashboards = pgTable("dashboards", {
  id: uuid("id").primaryKey().defaultRandom(),
  countryId: uuid("country_id").notNull().references(() => countries.id),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description"),
  ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
  shared: boolean("shared").notNull().default(false),
  isDefault: boolean("is_default").notNull().default(false),
  globalFilters: jsonb("global_filters").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const dashboardWidgets = pgTable("dashboard_widgets", {
  id: uuid("id").primaryKey().defaultRandom(),
  dashboardId: uuid("dashboard_id").notNull().references(() => dashboards.id, { onDelete: "cascade" }),
  type: text("type").notNull(),
  title: jsonb("title"),
  indicatorId: uuid("indicator_id").references(() => indicators.id, { onDelete: "set null" }),
  indicatorIds: uuid("indicator_ids").array().notNull(),
  config: jsonb("config").notNull(),
  filters: jsonb("filters").notNull(),
  position: jsonb("position").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
