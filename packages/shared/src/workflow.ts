import { z } from "zod";
import { ROLES, type Role } from "./roles";

/**
 * Validation workflow (SRS section 6, R-VW-1..6; ADR-0025 for the three-level circuit): states, configurable
 * transitions, exportability, visibility and the pure planning logic. No I/O here: the services in @mdp/db apply the result.
 */

/**
 * SRS 6.2 plus ADR-0025. `rejected` stands for "Rejected / Quarantined"; `regional_review` is the regional DTM
 * level between the mission review and the headquarters approval (three-level circuit).
 */
export const DATASET_STATES = ["ingested", "provisional", "under_review", "regional_review", "validated", "published", "rejected"] as const;
export type DatasetState = (typeof DATASET_STATES)[number];
export const datasetStateSchema = z.enum(DATASET_STATES);

export interface TransitionRule {
  from: DatasetState;
  to: DatasetState;
  /** Roles allowed to perform the transition (any one of them is enough; roles are additive). */
  roles: Role[];
  /** A non-empty reason must be supplied (recorded in the audit log). */
  requireReason: boolean;
}

/** Number of validation levels (ADR-0025): 2 = mission then headquarters (historical), 3 = mission, region, headquarters. */
export const WORKFLOW_LEVELS = [2, 3] as const;
export type WorkflowLevels = (typeof WORKFLOW_LEVELS)[number];
export const DEFAULT_WORKFLOW_LEVELS: WorkflowLevels = 3;

/**
 * How the regional level is performed: in the platform (the regional reviewer uses the Validation screen) or in an
 * external tool (the batch is exported, and the decision is recorded afterwards by the HQ reviewer or the project manager).
 */
export const REGIONAL_MODES = ["in_platform", "external"] as const;
export type RegionalMode = (typeof REGIONAL_MODES)[number];

export interface WorkflowConfig {
  levels: WorkflowLevels;
  transitions: TransitionRule[];
  /** States whose data may be sent to external systems (R-VW-4). */
  exportableStates: DatasetState[];
  /** When true, validation is refused while a comment thread is unresolved. */
  blockOnOpenThreads: boolean;
  /** Four-eyes rule: the user who submitted a batch to review may not perform its next transition. */
  fourEyes: boolean;
  regional: { mode: RegionalMode };
  /** Analysis after validation: report generation and AI drafts need the data to be validated or published. */
  reports: { requireValidated: boolean };
}

const ANALYST: Role[] = ["country_analyst"];
const REVIEWER: Role[] = ["hq_reviewer"];
const REGIONAL: Role[] = ["regional_reviewer"];
const MANAGER: Role[] = ["project_manager"];

/**
 * Default transitions of the two-level circuit (docs/design/04-validation.md 4.1, historical behaviour). The administrator
 * is deliberately absent (separation of duties); delegation is done by adding "administrator" to a rule in the project
 * configuration.
 */
export const TWO_LEVEL_TRANSITIONS: readonly TransitionRule[] = [
  { from: "ingested", to: "provisional", roles: ANALYST, requireReason: false },
  { from: "provisional", to: "under_review", roles: ANALYST, requireReason: false },
  { from: "under_review", to: "validated", roles: REVIEWER, requireReason: false },
  { from: "under_review", to: "rejected", roles: REVIEWER, requireReason: true },
  { from: "rejected", to: "provisional", roles: ANALYST, requireReason: false },
  { from: "validated", to: "published", roles: MANAGER, requireReason: false },
  // Reopen after validation or publication (R-VW-5), always with a reason.
  { from: "validated", to: "under_review", roles: [...ANALYST, ...REVIEWER, ...MANAGER], requireReason: true },
  { from: "published", to: "under_review", roles: [...ANALYST, ...REVIEWER, ...MANAGER], requireReason: true },
];

/**
 * Default transitions of the three-level circuit (ADR-0025). Mission: the analyst submits, a second member of the
 * mission team or the HQ reviewer passes the batch to the regional level (the four-eyes rule keeps the submitter out).
 * Region: the regional reviewer validates or rejects. Headquarters: the project manager publishes.
 */
export const THREE_LEVEL_TRANSITIONS: readonly TransitionRule[] = [
  { from: "ingested", to: "provisional", roles: ANALYST, requireReason: false },
  { from: "provisional", to: "under_review", roles: ANALYST, requireReason: false },
  { from: "under_review", to: "regional_review", roles: [...ANALYST, ...REVIEWER], requireReason: false },
  { from: "under_review", to: "rejected", roles: [...ANALYST, ...REVIEWER], requireReason: true },
  { from: "regional_review", to: "validated", roles: REGIONAL, requireReason: false },
  { from: "regional_review", to: "rejected", roles: REGIONAL, requireReason: true },
  { from: "rejected", to: "provisional", roles: ANALYST, requireReason: false },
  { from: "validated", to: "published", roles: MANAGER, requireReason: false },
  { from: "validated", to: "under_review", roles: [...ANALYST, ...REVIEWER, ...REGIONAL, ...MANAGER], requireReason: true },
  { from: "published", to: "under_review", roles: [...ANALYST, ...REVIEWER, ...REGIONAL, ...MANAGER], requireReason: true },
];

/** Default transitions of a circuit with `levels` levels (copies, safe to mutate). */
export function defaultTransitions(levels: WorkflowLevels): TransitionRule[] {
  return (levels === 2 ? TWO_LEVEL_TRANSITIONS : THREE_LEVEL_TRANSITIONS).map((t) => ({ ...t, roles: [...t.roles] }));
}

/** Historical name: the transitions of the default circuit. */
export const DEFAULT_TRANSITIONS: readonly TransitionRule[] = THREE_LEVEL_TRANSITIONS;

/** R-VW-4 default. `regional_review` is not exportable. */
export const DEFAULT_EXPORTABLE_STATES: readonly DatasetState[] = ["validated", "published"];

/** Defaults of a project without stored configuration, for `levels` levels. */
export function defaultWorkflowConfig(levels: WorkflowLevels = DEFAULT_WORKFLOW_LEVELS): WorkflowConfig {
  return {
    levels,
    transitions: defaultTransitions(levels),
    exportableStates: [...DEFAULT_EXPORTABLE_STATES],
    blockOnOpenThreads: false,
    fourEyes: true,
    regional: { mode: "in_platform" },
    reports: { requireValidated: true },
  };
}

export const DEFAULT_WORKFLOW_CONFIG: WorkflowConfig = defaultWorkflowConfig();

export const transitionRuleSchema = z.object({
  from: datasetStateSchema,
  to: datasetStateSchema,
  roles: z.array(z.enum(ROLES)).min(1).max(ROLES.length),
  requireReason: z.boolean().default(false),
});

export const workflowLevelsSchema = z.union([z.literal(2), z.literal(3)]);
export const regionalModeSchema = z.enum(REGIONAL_MODES);

export const workflowConfigSchema = z
  .object({
    levels: workflowLevelsSchema.default(DEFAULT_WORKFLOW_LEVELS),
    /** Omitted: the defaults of `levels`. */
    transitions: z.array(transitionRuleSchema).max(60).optional(),
    exportableStates: z.array(datasetStateSchema).max(DATASET_STATES.length),
    blockOnOpenThreads: z.boolean().default(false),
    fourEyes: z.boolean().default(true),
    regional: z.object({ mode: regionalModeSchema.default("in_platform") }).default({ mode: "in_platform" }),
    reports: z.object({ requireValidated: z.boolean().default(true) }).default({ requireValidated: true }),
  })
  .superRefine((cfg, ctx) => {
    const seen = new Set<string>();
    (cfg.transitions ?? []).forEach((t, i) => {
      if (t.from === t.to) ctx.addIssue({ code: "custom", message: "from and to must differ", path: ["transitions", i] });
      if (t.to === "ingested") ctx.addIssue({ code: "custom", message: "ingested is an initial state", path: ["transitions", i, "to"] });
      const key = `${t.from}>${t.to}`;
      if (seen.has(key)) ctx.addIssue({ code: "custom", message: "duplicate transition", path: ["transitions", i] });
      seen.add(key);
    });
  });

export type WorkflowConfigInput = z.input<typeof workflowConfigSchema>;

/** Stored shape accepted by resolveWorkflowConfig: every field optional, nested objects partial. */
export type StoredWorkflowConfig = Partial<Omit<WorkflowConfig, "regional" | "reports">> & {
  regional?: Partial<WorkflowConfig["regional"]> | null;
  reports?: Partial<WorkflowConfig["reports"]> | null;
};

/** Applies a stored (possibly partial or absent) configuration over the defaults of its number of levels. */
export function resolveWorkflowConfig(stored?: StoredWorkflowConfig | null): WorkflowConfig {
  const levels: WorkflowLevels = stored?.levels === 2 ? 2 : 3;
  const base = defaultWorkflowConfig(levels);
  return {
    levels,
    transitions: (stored?.transitions ?? base.transitions).map((t) => ({ ...t, roles: [...t.roles] })),
    exportableStates: [...(stored?.exportableStates ?? base.exportableStates)],
    blockOnOpenThreads: stored?.blockOnOpenThreads ?? base.blockOnOpenThreads,
    fourEyes: stored?.fourEyes ?? base.fourEyes,
    regional: { mode: stored?.regional?.mode ?? base.regional.mode },
    reports: { requireValidated: stored?.reports?.requireValidated ?? base.reports.requireValidated },
  };
}

/**
 * Whether data in `state` may be exported (R-VW-4). Reusable by the export layer, report generation and
 * any module deciding what leaves the platform. Default: validated and published only.
 */
export function isExportableState(state: DatasetState, config?: Pick<WorkflowConfig, "exportableStates"> | null): boolean {
  const states = config?.exportableStates ?? DEFAULT_EXPORTABLE_STATES;
  return states.includes(state);
}

/**
 * Analysis after validation (ADR-0025): among `states`, those a report or an AI draft may not draw on. Empty when the
 * project does not require validated data (`reports.requireValidated` false); otherwise the non-exportable states.
 */
export function analysisBlockedStates(states: readonly DatasetState[], config?: Pick<WorkflowConfig, "exportableStates" | "reports"> | null): DatasetState[] {
  if (config && !config.reports.requireValidated) return [];
  return states.filter((s) => !isExportableState(s, config));
}

/** SRS 6.2 "Visible to". Administrators see everything; project managers see validated and published data. */
export const STATE_VISIBILITY: Record<DatasetState, readonly Role[]> = {
  ingested: ["country_analyst"],
  provisional: ["country_analyst", "hq_reviewer", "regional_reviewer"],
  under_review: ["country_analyst", "hq_reviewer", "regional_reviewer"],
  regional_review: ["country_analyst", "hq_reviewer", "regional_reviewer"],
  validated: ["country_analyst", "hq_reviewer", "regional_reviewer", "project_manager"],
  published: ["country_analyst", "hq_reviewer", "regional_reviewer", "project_manager"],
  rejected: ["country_analyst", "hq_reviewer", "regional_reviewer"],
};

export function visibleStates(roles: readonly Role[]): DatasetState[] {
  if (roles.includes("administrator")) return [...DATASET_STATES];
  return DATASET_STATES.filter((s) => STATE_VISIBILITY[s].some((r) => roles.includes(r)));
}

/** Datasets in these states carry the "provisional data" disclaimer (R-VW-1). */
export function isProvisionalState(state: DatasetState): boolean {
  return state !== "validated" && state !== "published";
}

/** Review states: a decision is awaited (mission or regional level). */
export const REVIEW_STATES: readonly DatasetState[] = ["under_review", "regional_review"];

export type TransitionDenial = "invalid_transition" | "forbidden" | "reason_required" | "four_eyes";
export type TransitionPlan = { ok: true; rule: TransitionRule } | { ok: false; code: TransitionDenial; message: string };

/** Who submitted the batch to review (`provisional -> under_review`) and who acts now, for the four-eyes rule. */
export interface FourEyesContext {
  actorId: string;
  /** Actor of the last `provisional -> under_review` transition; null when unknown or done by the system. */
  submittedBy: string | null;
}

/** The transition leaves `under_review`: the submitter may not perform it when the four-eyes rule is on. */
export function violatesFourEyes(config: Pick<WorkflowConfig, "fourEyes">, from: DatasetState, eyes?: FourEyesContext | null): boolean {
  return Boolean(config.fourEyes && from === "under_review" && eyes?.submittedBy && eyes.submittedBy === eyes.actorId);
}

/** Decides whether `roles` may move a dataset from `from` to `to` under `config`. Pure. */
export function planTransition(
  config: WorkflowConfig,
  from: DatasetState,
  to: DatasetState,
  roles: readonly Role[],
  reason?: string | null,
  eyes?: FourEyesContext | null,
): TransitionPlan {
  const rule = config.transitions.find((t) => t.from === from && t.to === to);
  if (!rule) return { ok: false, code: "invalid_transition", message: `Transition ${from} -> ${to} is not allowed` };
  if (!rule.roles.some((r) => roles.includes(r))) {
    return { ok: false, code: "forbidden", message: "Your role does not allow this transition" };
  }
  if (violatesFourEyes(config, from, eyes)) {
    return { ok: false, code: "four_eyes", message: "The user who submitted the batch to review cannot perform its next transition" };
  }
  if (rule.requireReason && !reason?.trim()) return { ok: false, code: "reason_required", message: "A reason is required" };
  return { ok: true, rule };
}

/**
 * Transitions out of `from` that `roles` may perform; the UI shows only these (R-NF-11). With `eyes`, the transitions
 * the four-eyes rule forbids to this actor are left out as well.
 */
export function allowedTransitions(config: WorkflowConfig, from: DatasetState, roles: readonly Role[], eyes?: FourEyesContext | null): TransitionRule[] {
  if (violatesFourEyes(config, from, eyes)) return [];
  return config.transitions.filter((t) => t.from === from && t.roles.some((r) => roles.includes(r)));
}

/** Roles that may record an external regional decision (ADR-0025, `regional.mode = "external"`). */
export const REGIONAL_DECISION_ROLES: readonly Role[] = ["hq_reviewer", "project_manager", "administrator"];

/** Outcomes of the regional level. */
export const REGIONAL_DECISIONS = ["validated", "rejected"] as const;
export type RegionalDecision = (typeof REGIONAL_DECISIONS)[number];

// ---- API schemas ---------------------------------------------------------------------------------

const uuid = z.uuid();

export const createDatasetInputSchema = z
  .object({
    projectId: uuid,
    code: z.string().trim().min(1).max(60),
    name: z.string().trim().min(1).max(200).optional(),
    periodLabel: z.string().trim().max(100).optional(),
    periodStart: z.iso.date().optional(),
    periodEnd: z.iso.date().optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .refine((v) => !v.periodStart || !v.periodEnd || v.periodEnd >= v.periodStart, { message: "periodEnd before periodStart", path: ["periodEnd"] });

const periodDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");

export const listDatasetsQuerySchema = z.object({
  projectId: uuid.optional(),
  state: datasetStateSchema.optional(),
  q: z.string().trim().max(100).optional(),
  /** Batches whose period overlaps [from, to] (both days included); a batch without a dated period is always listed. */
  from: periodDay.optional(),
  to: periodDay.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const datasetSummaryQuerySchema = z.object({ projectId: uuid.optional(), from: periodDay.optional(), to: periodDay.optional() });

export const attachSubmissionsInputSchema = z.object({
  submissionIds: z.array(uuid).min(1).max(5000),
});

export const transitionInputSchema = z.object({
  to: datasetStateSchema,
  reason: z.string().trim().max(2000).optional(),
  /** Optimistic concurrency: refused with 409 when the dataset changed since it was read. */
  expectedVersion: z.number().int().min(1).optional(),
});

/**
 * Decision taken outside the platform at the regional level (ADR-0025, `regional.mode = "external"`): recorded by the
 * HQ reviewer or the project manager on a batch in `regional_review`. A rejection needs a reason.
 */
export const regionalDecisionInputSchema = z
  .object({
    decision: z.enum(REGIONAL_DECISIONS),
    /** Identifier of the decision in the external tool (e.g. the Data Validator reference). */
    externalReference: z.string().trim().min(1).max(200),
    /** When the regional team decided (ISO date or date-time), defaults to now. */
    decidedAt: z
      .string()
      .trim()
      .max(40)
      .refine((v) => !Number.isNaN(Date.parse(v)), { message: "Invalid date" })
      .optional(),
    reason: z.string().trim().max(2000).optional(),
    expectedVersion: z.number().int().min(1).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.decision === "rejected" && !v.reason?.trim()) ctx.addIssue({ code: "custom", message: "A reason is required", path: ["reason"] });
  });
export type RegionalDecisionInput = z.infer<typeof regionalDecisionInputSchema>;

/** Records of a batch on the Validation screen; `anomalies=true` keeps the records with at least one anomaly flag. */
export const listRecordsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
  anomalies: z.stringbool().optional(),
});

/** Snapshots of a batch; `withIds=true` adds the frozen submission ids. */
export const listSnapshotsQuerySchema = z.object({ withIds: z.stringbool().optional() });

/** States whose composition is frozen (ADR-0019): a snapshot is taken on entry, a source change reopens the batch. */
export const FROZEN_STATES: readonly DatasetState[] = ["validated", "published"];
export function isFrozenState(state: DatasetState): boolean {
  return FROZEN_STATES.includes(state);
}

/** Reason recorded when a source change reopens a frozen batch (audit, notification, batch note). */
export const SOURCE_CHANGE_REASON = "Modification KoBo après validation";

export const correctionInputSchema = z.object({
  submissionId: uuid,
  field: z.string().trim().min(1).max(200).optional(),
  /** Recorded in the audit log as given; callers must not pass personal data they are not entitled to log. */
  previousValue: z.unknown().optional(),
  newValue: z.unknown().optional(),
  reason: z.string().trim().min(1).max(2000),
});

export const COMMENT_LEVELS = ["dataset", "record", "field"] as const;
export type CommentLevel = (typeof COMMENT_LEVELS)[number];

export const createCommentInputSchema = z
  .object({
    body: z.string().trim().min(1).max(5000),
    level: z.enum(COMMENT_LEVELS).default("dataset"),
    submissionId: uuid.optional(),
    fieldName: z.string().trim().min(1).max(200).optional(),
    /** Reply to a thread: the target (level, record, field) is inherited from the root comment. */
    parentId: uuid.optional(),
    mentions: z.array(uuid).max(20).default([]),
  })
  .superRefine((v, ctx) => {
    if (v.parentId) return;
    if (v.level === "dataset" && (v.submissionId || v.fieldName)) ctx.addIssue({ code: "custom", message: "dataset comments have no target", path: ["level"] });
    if (v.level === "record" && (!v.submissionId || v.fieldName)) ctx.addIssue({ code: "custom", message: "record comments need submissionId only", path: ["submissionId"] });
    if (v.level === "field" && (!v.submissionId || !v.fieldName)) ctx.addIssue({ code: "custom", message: "field comments need submissionId and fieldName", path: ["fieldName"] });
  });

export const resolveCommentInputSchema = z.object({ resolved: z.boolean().default(true) });

export const listCommentsQuerySchema = z.object({
  level: z.enum(COMMENT_LEVELS).optional(),
  submissionId: uuid.optional(),
  resolved: z.enum(["true", "false"]).optional(),
});

// ---- Notifications (R-VW-6) ----------------------------------------------------------------------

/**
 * `dataset_changed_after_validation`: a KoBo change touched a validated or published batch, which went back to review (ADR-0019).
 * `dataset_awaiting_regional_review`: a batch reached the regional level of the three-level circuit (ADR-0025).
 */
export const NOTIFICATION_EVENTS = [
  "dataset_awaiting_review",
  "dataset_awaiting_regional_review",
  "comment_added",
  "dataset_validated",
  "dataset_rejected",
  "dataset_changed_after_validation",
] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

/** Historical preference channel of the workflow view (e-mail). Every channel of the gateway: USER_CHANNELS / GATEWAY_CHANNELS (./notifications.ts). */
export const WORKFLOW_CHANNELS = ["email"] as const;
export type NotificationChannelId = (typeof WORKFLOW_CHANNELS)[number];

export const notificationPreferencesInputSchema = z.object({
  preferences: z
    .array(
      z.object({
        event: z.enum(NOTIFICATION_EVENTS),
        channel: z.enum(WORKFLOW_CHANNELS).default("email"),
        enabled: z.boolean(),
      }),
    )
    .min(1)
    .max(NOTIFICATION_EVENTS.length * WORKFLOW_CHANNELS.length),
});

/** What a channel sender receives. Contains no comment text and no respondent data. */
export interface NotificationMessage {
  outboxId: number;
  event: NotificationEvent;
  channel: NotificationChannelId;
  recipient: { userId: string; email: string; name: string; locale: "fr" | "en" };
  payload: NotificationPayload;
}

export interface NotificationPayload {
  datasetId: string;
  datasetCode: string;
  datasetName: string;
  projectName: string;
  actorName: string | null;
  reason?: string | null;
  /** Path of the deep link inside the application, e.g. "/validation?lot=<id>" (R-VW-6). */
  link: string;
}

/** E-mail rendering contract of workflow messages (apps/worker/core/templates.ts). Delivery goes through the gateway adapters (ADR-0021). */
export interface NotificationSender {
  channel: NotificationChannelId;
  send(message: NotificationMessage): Promise<void>;
}

export type CreateDatasetInput = z.infer<typeof createDatasetInputSchema>;
export type TransitionInput = z.infer<typeof transitionInputSchema>;
export type CreateCommentInput = z.infer<typeof createCommentInputSchema>;
export type CorrectionInput = z.infer<typeof correctionInputSchema>;
