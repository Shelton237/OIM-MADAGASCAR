import { z } from "zod";
import { DEFAULT_EXPORTABLE_STATES, datasetStateSchema } from "./workflow";

/**
 * Contracts of the integrations area (reports, optional AI narrative, outbound export, DHIS2, flat files).
 * Owner: backend-integrations. API description: docs/api/integrations.md.
 */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");

export const PERIOD_TYPES = ["daily", "weekly", "monthly", "quarterly", "yearly", "custom"] as const;
export type PeriodType = (typeof PERIOD_TYPES)[number];

export const reportPeriodSchema = z.object({
  start: isoDate,
  end: isoDate,
  /** Human label shown in documents (round name, "2026-W05"). */
  label: z.string().trim().min(1).max(100),
  type: z.enum(PERIOD_TYPES).default("custom"),
});
export type ReportPeriod = z.infer<typeof reportPeriodSchema>;

// ---------------------------------------------------------------- reports

/** Office formats a template can have: Word, Excel and PowerPoint (ADR-0024); PDF is a copy of one of them. */
export const REPORT_FORMATS = ["docx", "xlsx", "pptx"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

/**
 * Languages of the deliverables (files, AI drafts, catalogue), decided by ADR-0030: French, English and Malagasy.
 * The interface itself stays in French and English (`localeSchema` of schemas.ts).
 */
export const REPORT_LOCALES = ["fr", "en", "mg"] as const;
export type ReportLocale = (typeof REPORT_LOCALES)[number];
export const reportLocaleSchema = z.enum(REPORT_LOCALES);
/** Reads any value as a report locale, French when unknown (old rows, interface locales). */
export const toReportLocale = (value: unknown): ReportLocale => (value === "en" || value === "mg" ? value : "fr");

export const reportParametersSchema = z.object({
  period: reportPeriodSchema,
  /** Restrict to these geography codes; absent = whole project. */
  geographyCodes: z.array(z.string().min(1).max(100)).max(500).optional(),
  indicatorCodes: z.array(z.string().min(1).max(100)).max(500).optional(),
  /** Data states included. Anything outside the exportable states makes the report provisional and is flagged in the file. */
  states: z.array(datasetStateSchema).min(1).default([...DEFAULT_EXPORTABLE_STATES]),
  /** Language of the texts, numbers and dates written in the file (ADR-0030). */
  locale: reportLocaleSchema.default("fr"),
});
export type ReportParameters = z.infer<typeof reportParametersSchema>;

export const createReportInputSchema = z.object({
  projectId: z.uuid(),
  templateId: z.uuid(),
  title: z.string().trim().min(1).max(200),
  parameters: reportParametersSchema,
});

export const generateRunInputSchema = z.object({
  /** Overrides the report's stored parameters for this version only. */
  parameters: reportParametersSchema.optional(),
  /** Insert AI drafts that were not reviewed yet (marked as unreviewed in the file). Default: only reviewed drafts. */
  includePendingDrafts: z.boolean().default(false),
});

export const updateTemplateInputSchema = z
  .object({ name: z.string().trim().min(1).max(200), active: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

// ---------------------------------------------------------------- AI narrative

/**
 * Wire formats of AI providers (ADR-0018). `openai_chat`: OpenAI-compatible chat completions servers (OpenAI, Mistral,
 * vLLM, Ollama...); `azure_openai`: Azure OpenAI (`api-key` header, deployment URLs); `anthropic`: Claude Messages API.
 */
export const AI_PROTOCOLS = ["openai_chat", "azure_openai", "anthropic"] as const;
export type AiProtocol = (typeof AI_PROTOCOLS)[number];
/** Former name of `openai_chat`, still accepted on input and converted by migration 0073. */
export const LEGACY_AI_PROTOCOL = "chat_completions";
export const ANTHROPIC_DEFAULT_ENDPOINT = "https://api.anthropic.com";
export const AI_DEFAULT_MAX_OUTPUT_TOKENS = 2000;
export const AI_DEFAULT_TEMPERATURE = 0.2;
export const AI_CONTEXT_MAX_CHARS = 2000;

export const aiProtocolSchema = z
  .enum(["openai_chat", "azure_openai", "anthropic", "chat_completions"])
  .transform((p): AiProtocol => (p === LEGACY_AI_PROTOCOL ? "openai_chat" : p));

export const aiProviderInputSchema = z
  .object({
    /** Base URL of the provider (https). Optional for `anthropic` (default https://api.anthropic.com). */
    endpoint: z.url().max(500).optional(),
    /** Model name; for Azure OpenAI, the deployment name. */
    model: z.string().trim().min(1).max(200),
    protocol: aiProtocolSchema.default("openai_chat"),
    /** Azure OpenAI only: `api-version` of deployment-style URLs (e.g. 2024-10-21). Absent = Azure v1 API. */
    apiVersion: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9._-]{1,40}$/, "Invalid api-version")
      .nullable()
      .optional(),
    /** Write-only. Omit to keep the stored key (same endpoint origin only); null removes it. */
    apiKey: z.string().min(1).max(2000).nullable().optional(),
    timeoutSeconds: z.number().int().min(5).max(300).default(60),
    maxOutputTokens: z.number().int().min(256).max(16_000).default(AI_DEFAULT_MAX_OUTPUT_TOKENS),
    temperature: z.number().min(0).max(1).default(AI_DEFAULT_TEMPERATURE),
  })
  .superRefine((v, ctx) => {
    if (!v.endpoint && v.protocol !== "anthropic") ctx.addIssue({ code: "custom", path: ["endpoint"], message: "Endpoint required for this protocol" });
    if (v.apiVersion && v.protocol !== "azure_openai") ctx.addIssue({ code: "custom", path: ["apiVersion"], message: "apiVersion is only used by Azure OpenAI" });
  });
export type AiProviderInput = z.input<typeof aiProviderInputSchema>;

const aiContextText = z.string().trim().max(AI_CONTEXT_MAX_CHARS).nullable().optional();
/** One optional text per deliverable language (ADR-0030). */
export const aiContextTextsSchema = z.object({ fr: aiContextText, en: aiContextText, mg: aiContextText }).strict();
export type AiContextTexts = z.infer<typeof aiContextTextsSchema>;

/**
 * Project context appended to the system prompt: audience, domain, tone, expected length. Plain text, per language
 * of the deliverables. `examples`: optional style samples per language (a paragraph or two in the expected tone,
 * figures excluded), appended after the context; the assistant imitates their register, never their numbers.
 */
export const aiContextSchema = aiContextTextsSchema.extend({ examples: aiContextTextsSchema.nullable().optional() }).strict();
export type AiContext = z.infer<typeof aiContextSchema>;

export const projectAiInputSchema = z
  .object({ enabled: z.boolean().optional(), context: aiContextSchema.optional() })
  .refine((v) => v.enabled !== undefined || v.context !== undefined, "Nothing to update");

export const aiDraftRequestSchema = z.object({
  /** Section keys to draft; absent = all narrative placeholders of the template. */
  sections: z.array(z.string().min(1).max(100)).max(50).optional(),
  /** Must be true: the caller has seen the payload (GET .../ai-payload). */
  confirmPayloadReviewed: z.literal(true),
});

export const aiDraftReviewSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accept") }),
  z.object({ action: z.literal("reject") }),
  z.object({ action: z.literal("edit"), text: z.string().trim().min(1).max(20_000) }),
]);

// ---------------------------------------------------------------- export layer

export const EXPORT_KINDS = ["dhis2", "flatfile"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];
export const EXPORT_TRIGGERS = ["manual", "scheduled", "on_publish"] as const;
export type ExportTrigger = (typeof EXPORT_TRIGGERS)[number];

export const exportScheduleSchema = z.object({
  frequency: z.enum(["daily", "weekly", "monthly"]),
  /** UTC. */
  hour: z.number().int().min(0).max(23).default(2),
  minute: z.number().int().min(0).max(59).default(0),
  /** 1 (Monday) to 7 (Sunday), weekly only. */
  weekday: z.number().int().min(1).max(7).optional(),
  /** 1 to 28, monthly only. */
  dayOfMonth: z.number().int().min(1).max(28).optional(),
  /** Scheduled runs export the last complete period of this type. */
  periodType: z.enum(["weekly", "monthly", "quarterly", "yearly"]).default("weekly"),
});
export type ExportSchedule = z.infer<typeof exportScheduleSchema>;

export const createExportTargetSchema = z.object({
  name: z.string().trim().min(1).max(200),
  kind: z.enum(EXPORT_KINDS),
  /** null = usable for every project of the country. */
  projectId: z.uuid().nullable().default(null),
  /** Connector specific, non secret (validated by the connector). */
  config: z.record(z.string(), z.unknown()).default({}),
  /** Write-only credential (DHIS2 password or API token). */
  secret: z.string().min(1).max(2000).optional(),
  exportableStates: z.array(datasetStateSchema).min(1).default([...DEFAULT_EXPORTABLE_STATES]),
  trigger: z.enum(EXPORT_TRIGGERS).default("manual"),
  schedule: exportScheduleSchema.nullable().default(null),
  enabled: z.boolean().default(true),
  /** Real transmissions stay refused until true (set once the target instance is validated, question Q11). */
  liveEnabled: z.boolean().default(false),
});

export const updateExportTargetSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    projectId: z.uuid().nullable(),
    config: z.record(z.string(), z.unknown()),
    /** Write-only; null removes the stored credential. */
    secret: z.string().min(1).max(2000).nullable(),
    exportableStates: z.array(datasetStateSchema).min(1),
    trigger: z.enum(EXPORT_TRIGGERS),
    schedule: exportScheduleSchema.nullable(),
    enabled: z.boolean(),
    liveEnabled: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

export const transformSchema = z.object({
  /** value * scale */
  scale: z.number().finite().default(1),
  /** Decimals kept (0-10); absent = unchanged. */
  decimals: z.number().int().min(0).max(10).optional(),
  /** Round to an integer (takes precedence over decimals). */
  integer: z.boolean().default(false),
});
export type Transform = z.infer<typeof transformSchema>;

export const exportMappingSchema = z.object({
  indicatorCode: z.string().trim().min(1).max(100),
  /** Target identifier: a DHIS2 data element uid, or a column name for flat files. */
  targetElement: z.string().trim().min(1).max(200),
  /** Extra target dimensions (DHIS2 categoryOptionCombo, attributeOptionCombo). */
  targetOptions: z.record(z.string(), z.string().max(200)).default({}),
  transform: transformSchema.default({ scale: 1, integer: false }),
  enabled: z.boolean().default(true),
});
export type ExportMappingInput = z.infer<typeof exportMappingSchema>;
export const putMappingsSchema = z.object({ mappings: z.array(exportMappingSchema).max(2000) });

export const unitMappingSchema = z.object({
  /** Platform administrative unit code. */
  unitCode: z.string().trim().min(1).max(100),
  /** Target organisation unit id (DHIS2 uid). */
  targetUnit: z.string().trim().min(1).max(200),
});
export const putUnitMappingsSchema = z.object({ unitMappings: z.array(unitMappingSchema).max(20_000) });

export const createExportJobSchema = z.object({
  targetId: z.uuid(),
  projectId: z.uuid(),
  period: reportPeriodSchema,
  unitCodes: z.array(z.string().min(1).max(100)).max(5000).optional(),
  mode: z.enum(["dry_run", "live"]).default("dry_run"),
  /** Subset of the target's exportable states; a state that is not exportable is refused with 422. */
  states: z.array(datasetStateSchema).min(1).optional(),
  /** Create a new job even if an identical one already succeeded. */
  force: z.boolean().default(false),
});

export const EXPORT_JOB_STATUSES = ["queued", "running", "succeeded", "partial", "failed", "dry_run", "retry_wait", "refused"] as const;
export type ExportJobStatus = (typeof EXPORT_JOB_STATUSES)[number];
export const REPORT_RUN_STATUSES = ["queued", "running", "succeeded", "failed"] as const;
export type ReportRunStatus = (typeof REPORT_RUN_STATUSES)[number];

// ---------------------------------------------------------------- validated data feed (ADR-0029)

/** Collections of the read-only OData feed; `Flows` is empty unless the project names its flow indicators. */
export const FEED_COLLECTIONS = ["Indicators", "Periods", "Units", "Sites", "Aggregates", "Flows", "Batches"] as const;
export type FeedCollection = (typeof FEED_COLLECTIONS)[number];
export const feedCollectionSchema = z.enum(FEED_COLLECTIONS);

/** Levels of aggregation a token may read; "site" is the monitoring point level. */
export const FEED_LEVELS = ["country", "region", "district", "commune", "site"] as const;
export type FeedLevel = (typeof FEED_LEVELS)[number];

export const feedScopeSchema = z.object({
  /** Collections the token may read (empty = all). */
  collections: z.array(feedCollectionSchema).max(FEED_COLLECTIONS.length).default([]),
  /** Aggregation levels the token may read (empty = all). */
  levels: z.array(z.enum(FEED_LEVELS)).max(FEED_LEVELS.length).default([]),
  /** Accept the token as the `key` query parameter (Power BI Service "Web API key"), besides the Authorization header. */
  allowUrlKey: z.boolean().default(false),
});
export type FeedScope = z.infer<typeof feedScopeSchema>;

export const createFeedTokenSchema = z.object({
  projectId: z.uuid(),
  /** Partner the token is issued to (ministry, WHO, cluster...). */
  label: z.string().trim().min(1).max(200),
  scope: feedScopeSchema.default({ collections: [], levels: [], allowUrlKey: false }),
  /** ISO timestamp; absent = no expiry. */
  expiresAt: z.iso.datetime().nullable().default(null),
});
export type CreateFeedTokenInput = z.input<typeof createFeedTokenSchema>;
