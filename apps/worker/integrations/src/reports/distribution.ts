import { and, desc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import {
  aiPayloadLogs,
  auditActor,
  datasets,
  recordAudit,
  reportAiDrafts,
  reportDeliveries,
  reportRuns,
  reports,
  reportTemplates,
  users,
  type AuditActor,
  type Db,
  type ReportDeliveryRow,
  type ReportRow,
  type RequestContext,
} from "@mdp/db";
import { DEFAULT_EXPORTABLE_STATES, exportScheduleSchema, reportParametersSchema, type ExportSchedule, type ReportFormat, type ReportPeriod } from "@mdp/shared";
import { actorById } from "../audit";
import { sha256 } from "../crypto";
import { fail, notFound } from "../errors";
import { lastCompletePeriod, nextRunAfter } from "../export/periods";
import { mailLocaleOf, mailMessages, REPORT_LANGUAGE_NAMES, toReportLocale } from "./i18n";
import { linkTtlHours, reportLinkUrl, type LinkFormat } from "./links";
import { PDF_MIME, pdfServiceUrl } from "./pdf";
import { countBasisSubmissions, samePeriod } from "./preview";
import { formatOfFileName, insertRun, MIME } from "./service";

/**
 * Scheduled reports and distribution by e-mail ("bulletins"). A report may be sent on a schedule (last complete period,
 * same rule as the scheduled exports) and/or each time a batch of its project is published, to a list of addresses,
 * as Word, Excel and/or PDF. Every send is a row of report_deliveries (the queue of the worker) and an audit event.
 *
 * Safety rules (R-RP-5, R-VW-1): nothing is sent when the figures include states other than validated and
 * published, unless the distribution explicitly allows provisional data (`allowProvisional`, the e-mail then carries a
 * warning and the file its "provisional data" notice); nothing is sent while an AI draft of the period waits for review;
 * an automatic send also needs the person who set it up to still hold `report:publish` on the project. Held back
 * deliveries are `blocked` with a reason, never sent later on their own.
 *
 * Recipients are external addresses and/or platform users (resolved at send time: active users who can still read the
 * project). Files larger than REPORT_MAIL_ATTACH_MAX_MB (8 MB by default) are replaced by signed, expiring links.
 *
 * TODO(ADR to come, "notifications unifiées"): e-mail goes through the ReportMailer given by the worker (SMTP_* like
 * the notification channels); when notifications are unified this becomes one more channel of that service.
 */

export const REPORT_DELIVERY_FORMATS = ["docx", "xlsx", "pptx", "pdf"] as const;
export type DeliveryFormat = (typeof REPORT_DELIVERY_FORMATS)[number];
export const MAX_RECIPIENTS = 50;
const MAX_ATTEMPTS = 3;
const RETRY_SECONDS = [60, 300, 900];
/** A delivery waiting for its versions is looked at again after this delay. */
const LEASE_SECONDS = 30;
/** Default cap of the attachments of one e-mail (REPORT_MAIL_ATTACH_MAX_MB); above it the e-mail carries links. */
export const DEFAULT_ATTACH_MAX_MB = 8;

/** Plain address: no display name, no spaces, no characters that could alter a mail header. */
const EMAIL_RE = /^[^\s@<>(),;:"[\]\\]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export const recipientSchema = z.string().trim().toLowerCase().max(254).regex(EMAIL_RE, "Invalid e-mail address");

export const distributionInputSchema = z
  .object({
    /** Automatic sends (schedule, publication) are active. Manual sends only need recipients and formats. */
    enabled: z.boolean(),
    /** Same shape as the export schedules (UTC): frequency, hour, minute, weekday, dayOfMonth, periodType. */
    schedule: exportScheduleSchema.nullable().default(null),
    /** Send when a batch of the project is published (period of the batch). */
    onPublish: z.boolean().default(false),
    recipients: z.array(recipientSchema).max(MAX_RECIPIENTS).default([]),
    /** Platform users (ids) who receive the report; their address is read at send time. */
    recipientUserIds: z.array(z.uuid()).max(MAX_RECIPIENTS).default([]),
    /**
     * Send even when the report includes provisional states (default false: such a report is never distributed).
     * Explicit choice, audited; the e-mail carries a warning.
     */
    allowProvisional: z.boolean().default(false),
    formats: z.array(z.enum(REPORT_DELIVERY_FORMATS)).min(1).max(REPORT_DELIVERY_FORMATS.length),
    /** Template of one other office format (for instance the Excel annex of a Word or PowerPoint report). */
    annexTemplateId: z.uuid().nullable().default(null),
  })
  .strict();
export type DistributionInput = z.input<typeof distributionInputSchema>;

export interface Distribution {
  enabled: boolean;
  schedule: ExportSchedule | null;
  onPublish: boolean;
  recipients: string[];
  recipientUserIds: string[];
  allowProvisional: boolean;
  formats: DeliveryFormat[];
  annexTemplateId: string | null;
  configuredBy: string | null;
  updatedAt: string;
}

/** The person who sends e-mail for the platform; implemented by the worker with nodemailer (apps/worker/core). */
export interface ReportMail {
  /** Recipients are blind copies: they do not see each other's address. */
  bcc: string[];
  subject: string;
  text: string;
  attachments: { filename: string; content: Buffer; contentType: string }[];
}
export interface ReportMailer {
  send(mail: ReportMail): Promise<void>;
}

export function mailConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.SMTP_HOST?.trim());
}

export function readDistribution(report: Pick<ReportRow, "distribution">): Distribution | null {
  const d = report.distribution as Partial<Distribution> | null;
  if (!d || typeof d !== "object" || !Array.isArray(d.formats)) return null;
  return {
    enabled: Boolean(d.enabled),
    schedule: d.schedule ? exportScheduleSchema.parse(d.schedule) : null,
    onPublish: Boolean(d.onPublish),
    recipients: Array.isArray(d.recipients) ? d.recipients : [],
    recipientUserIds: Array.isArray(d.recipientUserIds) ? d.recipientUserIds.filter((x): x is string => typeof x === "string") : [],
    allowProvisional: d.allowProvisional === true,
    formats: d.formats.filter((f): f is DeliveryFormat => (REPORT_DELIVERY_FORMATS as readonly string[]).includes(f)),
    annexTemplateId: d.annexTemplateId ?? null,
    configuredBy: d.configuredBy ?? null,
    updatedAt: d.updatedAt ?? "",
  };
}

const exportableOnly = (states: readonly string[]) => states.every((s) => (DEFAULT_EXPORTABLE_STATES as readonly string[]).includes(s));

/** Distribution settings of a report with what this platform can do (PDF service, SMTP). */
export async function getDistribution(db: Db, report: ReportRow, env: Record<string, string | undefined> = process.env) {
  const [tpl] = await db.select({ format: reportTemplates.format }).from(reportTemplates).where(eq(reportTemplates.id, report.templateId));
  const parameters = reportParametersSchema.parse(report.parameters);
  return {
    reportId: report.id,
    templateFormat: (tpl?.format ?? "docx") as ReportFormat,
    distribution: readDistribution(report),
    nextRunAt: report.nextRunAt ? report.nextRunAt.toISOString() : null,
    /** The report states allow distribution without the explicit provisional choice (validated and published only). */
    eligible: exportableOnly(parameters.states),
    /** The report includes provisional states: distribution needs `allowProvisional`. */
    provisional: !exportableOnly(parameters.states),
    capabilities: { pdf: Boolean(pdfServiceUrl(env)), mail: mailConfigured(env) },
  };
}

/** Saves the distribution of a report (needs report:publish, checked by the route). Audited. */
export async function putDistribution(
  db: Db,
  ctx: RequestContext,
  report: ReportRow,
  raw: unknown,
  deps: { now?: () => Date; env?: Record<string, string | undefined> } = {},
) {
  const env = deps.env ?? process.env;
  const now = (deps.now ?? (() => new Date()))();
  const input = distributionInputSchema.parse(raw);
  const recipients = [...new Set(input.recipients)];
  const recipientUserIds = [...new Set(input.recipientUserIds)].sort();
  const formats = REPORT_DELIVERY_FORMATS.filter((f) => input.formats.includes(f));
  const parameters = reportParametersSchema.parse(report.parameters);
  if (!exportableOnly(parameters.states) && !input.allowProvisional) {
    throw fail("provisional_not_allowed", "validation_failed", "This report includes provisional data: allow it explicitly to distribute it", { states: parameters.states });
  }
  if (recipientUserIds.length) {
    const found = await db
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.id, recipientUserIds), eq(users.countryId, report.countryId)));
    const known = new Set(found.map((u) => u.id));
    const unknown = recipientUserIds.filter((id) => !known.has(id));
    if (unknown.length) throw fail("unknown_recipient", "validation_failed", "Some recipients are not users of this platform", { userIds: unknown });
  }
  const [tpl] = await db.select().from(reportTemplates).where(eq(reportTemplates.id, report.templateId));
  if (!tpl) throw notFound("Template");
  const otherFormats = formats.filter((f) => f !== "pdf" && f !== tpl.format);
  let annexTemplateId: string | null = null;
  if (otherFormats.length > 1) throw fail("annex_single_format", "validation_failed", "A distribution carries the report's format and at most one other office format", { formats: otherFormats });
  if (otherFormats.length) {
    if (!input.annexTemplateId) throw fail("annex_template_required", "validation_failed", `A ${otherFormats[0]} template is needed for this format`, { format: otherFormats[0] });
    const [annex] = await db
      .select({ id: reportTemplates.id, format: reportTemplates.format, active: reportTemplates.active })
      .from(reportTemplates)
      .where(and(eq(reportTemplates.id, input.annexTemplateId), eq(reportTemplates.countryId, report.countryId)));
    if (!annex || !annex.active || annex.format !== otherFormats[0]) throw fail("annex_template_invalid", "validation_failed", "The annex template must be an active template of the other format");
    annexTemplateId = annex.id;
  }
  if (formats.includes("pdf") && !pdfServiceUrl(env)) throw fail("pdf_unavailable", "conflict", "PDF conversion is not configured on this platform");
  if (input.enabled && !input.schedule && !input.onPublish) throw fail("trigger_required", "validation_failed", "Choose a schedule or the publication of a batch");
  if (input.enabled && recipients.length === 0 && recipientUserIds.length === 0) throw fail("recipients_required", "validation_failed", "At least one recipient is required");

  const previous = readDistribution(report);
  const next: Distribution = {
    enabled: input.enabled,
    schedule: input.schedule,
    onPublish: input.onPublish,
    recipients,
    recipientUserIds,
    allowProvisional: input.allowProvisional,
    formats,
    annexTemplateId,
    configuredBy: ctx.actor.id,
    updatedAt: now.toISOString(),
  };
  const nextRunAt = next.enabled && next.schedule ? nextRunAfter(next.schedule, now) : null;
  // Publications before the trigger was switched on are not sent.
  const watchingBefore = Boolean(previous?.enabled && previous.onPublish);
  const publishWatermark = next.enabled && next.onPublish ? (watchingBefore && report.publishWatermark ? report.publishWatermark : now) : null;
  await db.transaction(async (tx) => {
    await tx.update(reports).set({ distribution: next, nextRunAt, publishWatermark, updatedAt: now }).where(eq(reports.id, report.id));
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: report.countryId,
      projectId: report.projectId,
      action: "report.distribution.update",
      entityType: "report",
      entityId: report.id,
      previous: previous ? { ...previous } : null,
      next: { ...next, nextRunAt },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
  });
  const [fresh] = await db.select().from(reports).where(eq(reports.id, report.id));
  return getDistribution(db, fresh!, env);
}

// ------------------------------------------------------------------------------------------------ deliveries

export function deliveryView(d: ReportDeliveryRow) {
  return {
    id: d.id,
    reportId: d.reportId,
    trigger: d.trigger as "manual" | "scheduled" | "on_publish",
    period: d.period as ReportPeriod,
    recipients: d.recipients,
    formats: d.formats as DeliveryFormat[],
    status: d.status as "queued" | "generating" | "retry_wait" | "sent" | "blocked" | "failed",
    reason: d.reason,
    error: d.error,
    attempts: d.attempts,
    files: d.files,
    runIds: d.runIds,
    createdAt: d.createdAt,
    finishedAt: d.finishedAt,
  };
}

export async function listDeliveries(db: Db, reportId: string, limit = 50) {
  const rows = await db.select().from(reportDeliveries).where(eq(reportDeliveries.reportId, reportId)).orderBy(desc(reportDeliveries.createdAt)).limit(Math.min(limit, 200));
  return rows.map(deliveryView);
}

const periodKey = (p: ReportPeriod) => `${p.start}/${p.end}`;

/** Inserts a delivery (an automatic one at most once per period). Returns null when it already exists. */
async function createDelivery(
  db: Db,
  input: { report: ReportRow; trigger: "manual" | "scheduled" | "on_publish"; period: ReportPeriod; distribution: Distribution; requestedBy: string | null; actor: AuditActor | null; extra?: Record<string, unknown>; ctx?: RequestContext },
): Promise<ReportDeliveryRow | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(reportDeliveries)
      .values({
        countryId: input.report.countryId,
        projectId: input.report.projectId,
        reportId: input.report.id,
        trigger: input.trigger,
        period: input.period,
        periodKey: periodKey(input.period),
        recipients: input.distribution.recipients,
        formats: input.distribution.formats,
        requestedBy: input.requestedBy,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) return null;
    await recordAudit(tx, {
      actor: input.actor,
      countryId: input.report.countryId,
      projectId: input.report.projectId,
      action: "report.delivery.request",
      entityType: "report_delivery",
      entityId: row.id,
      next: { reportId: input.report.id, trigger: input.trigger, period: input.period, recipients: row.recipients, formats: row.formats, ...input.extra },
      ip: input.ctx?.ip,
      requestId: input.ctx?.requestId,
    });
    return row;
  });
}

/** "Send now" from the Reports screen: the report period, the saved recipients and formats (report:publish). */
export async function requestDelivery(
  db: Db,
  ctx: RequestContext,
  report: ReportRow,
  input: { period?: ReportPeriod } = {},
  env: Record<string, string | undefined> = process.env,
) {
  const distribution = readDistribution(report);
  if (!distribution || distribution.recipients.length + distribution.recipientUserIds.length === 0) {
    throw fail("distribution_not_configured", "conflict", "Save recipients and formats first");
  }
  const parameters = reportParametersSchema.parse(report.parameters);
  if (!exportableOnly(parameters.states) && !distribution.allowProvisional) {
    throw fail("provisional_not_allowed", "validation_failed", "This report includes provisional data: allow it explicitly to distribute it");
  }
  if (!mailConfigured(env)) throw fail("mail_not_configured", "conflict", "E-mail (SMTP) is not configured on this platform");
  const row = await createDelivery(db, {
    report,
    trigger: "manual",
    period: input.period ?? parameters.period,
    distribution,
    requestedBy: ctx.actor.id,
    actor: auditActor(ctx.actor),
    ctx,
  });
  return deliveryView(row!);
}

// ------------------------------------------------------------------------------------------------ triggers (worker)

export interface DeliveryDeps {
  now: () => Date;
  /** null: no SMTP configured, deliveries fail with `mail_not_configured`. */
  mailer: ReportMailer | null;
  env?: Record<string, string | undefined>;
}

const logError = (msg: string, extra: Record<string, unknown>) => console.error(JSON.stringify({ level: "error", msg, ...extra }));

/** Creates the deliveries of the scheduled reports that are due (last complete period). Idempotent per period. */
export async function enqueueDueReportDeliveries(db: Db, deps: Pick<DeliveryDeps, "now">): Promise<string[]> {
  const now = deps.now();
  const due = await db.select().from(reports).where(and(lte(reports.nextRunAt, now), sql`(${reports.distribution}->>'enabled')::boolean IS TRUE`));
  const ids: string[] = [];
  for (const r of due) {
    const distribution = readDistribution(r);
    const schedule = distribution?.schedule ?? null;
    // Move the schedule first (compare-and-set) so concurrent workers do not enqueue twice.
    const moved = await db
      .update(reports)
      .set({ nextRunAt: schedule ? nextRunAfter(schedule, now) : null, lastScheduledAt: now })
      .where(and(eq(reports.id, r.id), eq(reports.nextRunAt, r.nextRunAt as Date)))
      .returning({ id: reports.id });
    if (!moved.length || !schedule || !distribution) continue;
    try {
      const row = await createDelivery(db, {
        report: r,
        trigger: "scheduled",
        period: lastCompletePeriod(schedule.periodType, now),
        distribution,
        requestedBy: distribution.configuredBy,
        actor: await actorById(db, distribution.configuredBy),
      });
      if (row) ids.push(row.id);
    } catch (err) {
      logError("scheduled report delivery not queued", { reportId: r.id, err: (err as Error).message });
    }
  }
  return ids;
}

/**
 * Batches published since the last look, for the reports whose distribution follows publications: one delivery per
 * period of those batches (the report period when a batch has no dates).
 */
export async function enqueuePublishedReportDeliveries(db: Db, deps: Pick<DeliveryDeps, "now">): Promise<string[]> {
  const watching = await db
    .select()
    .from(reports)
    .where(and(sql`${reports.publishWatermark} IS NOT NULL`, sql`(${reports.distribution}->>'enabled')::boolean IS TRUE`, sql`(${reports.distribution}->>'onPublish')::boolean IS TRUE`));
  const ids: string[] = [];
  for (const r of watching) {
    const since = r.publishWatermark as Date;
    const published = await db
      .select({ id: datasets.id, periodStart: datasets.periodStart, periodEnd: datasets.periodEnd, periodLabel: datasets.periodLabel, at: datasets.stateChangedAt })
      .from(datasets)
      .where(and(eq(datasets.projectId, r.projectId), eq(datasets.state, "published"), gt(datasets.stateChangedAt, since), lte(datasets.stateChangedAt, deps.now())))
      .orderBy(datasets.stateChangedAt);
    if (!published.length) continue;
    const latest = published.reduce((m, d) => (d.at > m ? d.at : m), since);
    const moved = await db
      .update(reports)
      .set({ publishWatermark: latest })
      .where(and(eq(reports.id, r.id), eq(reports.publishWatermark, since)))
      .returning({ id: reports.id });
    const distribution = readDistribution(r);
    if (!moved.length || !distribution) continue;
    const fallback = reportParametersSchema.parse(r.parameters).period;
    const periods = new Map<string, { period: ReportPeriod; datasetIds: string[] }>();
    for (const d of published) {
      const period: ReportPeriod =
        d.periodStart && d.periodEnd ? { start: d.periodStart, end: d.periodEnd, label: d.periodLabel || `${d.periodStart} - ${d.periodEnd}`, type: "custom" } : fallback;
      const entry = periods.get(periodKey(period)) ?? { period, datasetIds: [] };
      entry.datasetIds.push(d.id);
      periods.set(periodKey(period), entry);
    }
    for (const { period, datasetIds } of periods.values()) {
      try {
        const row = await createDelivery(db, {
          report: r,
          trigger: "on_publish",
          period,
          distribution,
          requestedBy: distribution.configuredBy,
          actor: await actorById(db, distribution.configuredBy),
          extra: { datasetIds },
        });
        if (row) ids.push(row.id);
      } catch (err) {
        logError("on-publish report delivery not queued", { reportId: r.id, err: (err as Error).message });
      }
    }
  }
  return ids;
}

/**
 * Direct call for the workflow (a batch was just published), alternative to the polling above; same deliveries,
 * created at most once per report and period.
 */
export async function enqueueOnPublishReports(db: Db, event: { projectId: string; period: ReportPeriod }): Promise<string[]> {
  const list = await db
    .select()
    .from(reports)
    .where(and(eq(reports.projectId, event.projectId), sql`(${reports.distribution}->>'enabled')::boolean IS TRUE`, sql`(${reports.distribution}->>'onPublish')::boolean IS TRUE`));
  const ids: string[] = [];
  for (const r of list) {
    const distribution = readDistribution(r);
    if (!distribution) continue;
    const row = await createDelivery(db, { report: r, trigger: "on_publish", period: event.period, distribution, requestedBy: distribution.configuredBy, actor: await actorById(db, distribution.configuredBy) });
    if (row) ids.push(row.id);
  }
  return ids;
}

// ------------------------------------------------------------------------------------------------ processing (worker)

async function finish(
  db: Db,
  d: ReportDeliveryRow,
  now: Date,
  outcome: {
    status: "sent" | "blocked" | "failed" | "retry_wait";
    reason?: string | null;
    error?: string | null;
    files?: ReportDeliveryRow["files"];
    attempts?: number;
    retryAt?: Date;
    /** Final list of addresses (external ones and those of the user recipients). */
    recipients?: string[];
    /** The files were sent as signed links rather than attachments. */
    links?: boolean;
  },
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .update(reportDeliveries)
      .set({
        status: outcome.status,
        reason: outcome.reason ?? null,
        error: outcome.error ? outcome.error.slice(0, 500) : null,
        ...(outcome.files ? { files: outcome.files } : {}),
        ...(outcome.recipients ? { recipients: outcome.recipients } : {}),
        ...(outcome.attempts !== undefined ? { attempts: outcome.attempts } : {}),
        ...(outcome.status === "retry_wait" ? { nextAttemptAt: outcome.retryAt ?? now, finishedAt: null } : { finishedAt: now }),
      })
      .where(eq(reportDeliveries.id, d.id));
    await recordAudit(tx, {
      actor: await actorById(tx, d.requestedBy),
      countryId: d.countryId,
      projectId: d.projectId,
      action: outcome.status === "sent" ? "report.delivery.sent" : outcome.status === "retry_wait" ? "report.delivery.retry_scheduled" : `report.delivery.${outcome.status}`,
      entityType: "report_delivery",
      entityId: d.id,
      next: {
        reportId: d.reportId,
        trigger: d.trigger,
        period: d.period,
        recipients: outcome.recipients ?? d.recipients,
        status: outcome.status,
        ...(outcome.links ? { delivery: "links" } : {}),
        reason: outcome.reason ?? null,
        error: outcome.error ? outcome.error.slice(0, 300) : null,
        ...(outcome.files ? { files: outcome.files } : {}),
      },
    });
  });
}

/** Generates the versions of the queued deliveries (they are then processed with the other versions). */
export async function startQueuedDeliveries(db: Db, deps: Pick<DeliveryDeps, "now">): Promise<number> {
  let started = 0;
  for (;;) {
    const now = deps.now();
    const claimed = await db.transaction(async (tx) => {
      const [d] = await tx
        .select()
        .from(reportDeliveries)
        .where(eq(reportDeliveries.status, "queued"))
        .orderBy(reportDeliveries.createdAt)
        .limit(1)
        .for("update", { skipLocked: true });
      if (!d) return null;
      const [report] = await tx.select().from(reports).where(eq(reports.id, d.reportId));
      const distribution = report ? readDistribution(report) : null;
      const [tpl] = report ? await tx.select().from(reportTemplates).where(eq(reportTemplates.id, report.templateId)) : [];
      if (!report || !tpl) return { d, error: "Report or template no longer exists" };
      const base = reportParametersSchema.parse(report.parameters);
      const parameters = { ...base, period: d.period as ReportPeriod };
      const formats = d.formats as DeliveryFormat[];
      const runIds: string[] = [];
      const main = await insertRun(tx as unknown as Db, {
        reportId: report.id,
        template: tpl,
        parameters,
        includePendingDrafts: false,
        pdfRequested: formats.includes("pdf"),
        deliveryId: d.id,
        requestedBy: d.requestedBy,
      });
      runIds.push(main.id);
      const annexFormat = formats.find((f) => f !== "pdf" && f !== tpl.format);
      if (annexFormat) {
        const [annex] = distribution?.annexTemplateId
          ? await tx.select().from(reportTemplates).where(and(eq(reportTemplates.id, distribution.annexTemplateId), eq(reportTemplates.format, annexFormat)))
          : [];
        if (!annex) return { d, error: `No ${annexFormat} template configured for this distribution` };
        const extra = await insertRun(tx as unknown as Db, { reportId: report.id, template: annex, parameters, includePendingDrafts: false, deliveryId: d.id, requestedBy: d.requestedBy });
        runIds.push(extra.id);
      }
      await tx.update(reportDeliveries).set({ status: "generating", runIds, startedAt: now, nextAttemptAt: now }).where(eq(reportDeliveries.id, d.id));
      await recordAudit(tx, {
        actor: await actorById(tx, d.requestedBy),
        countryId: d.countryId,
        projectId: d.projectId,
        action: "report.generate.request",
        entityType: "report_delivery",
        entityId: d.id,
        next: { reportId: report.id, runIds, period: d.period, trigger: d.trigger },
      });
      return { d, error: null as string | null };
    });
    if (!claimed) return started;
    if (claimed.error) await finish(db, claimed.d, now, { status: "failed", reason: "configuration", error: claimed.error });
    started++;
  }
}

/** Claims one delivery whose versions may be ready; null when none is due. `progressed`: false while versions are being generated. */
export async function processNextDelivery(db: Db, deps: DeliveryDeps): Promise<{ id: string; progressed: boolean } | null> {
  const now = deps.now();
  const d = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(reportDeliveries)
      .where(and(inArray(reportDeliveries.status, ["generating", "retry_wait"]), lte(reportDeliveries.nextAttemptAt, now)))
      .orderBy(reportDeliveries.nextAttemptAt, reportDeliveries.createdAt)
      .limit(1)
      .for("update", { skipLocked: true });
    if (!row) return null;
    // Lease: the row is not looked at again before this delay (another worker, or the next tick).
    await tx.update(reportDeliveries).set({ nextAttemptAt: new Date(now.getTime() + LEASE_SECONDS * 1000) }).where(eq(reportDeliveries.id, row.id));
    return row;
  });
  if (!d) return null;
  try {
    return { id: d.id, progressed: await deliver(db, d, deps, now) };
  } catch (err) {
    await finish(db, d, now, { status: "failed", reason: "unexpected", error: (err as Error).message });
    return { id: d.id, progressed: true };
  }
}

async function deliver(db: Db, d: ReportDeliveryRow, deps: DeliveryDeps, now: Date): Promise<boolean> {
  const runs = d.runIds.length ? await db.select().from(reportRuns).where(inArray(reportRuns.id, d.runIds)) : [];
  if (runs.length !== d.runIds.length || runs.length === 0) {
    await finish(db, d, now, { status: "failed", reason: "generation_failed", error: "A version of this delivery no longer exists" });
    return true;
  }
  if (runs.some((r) => r.status === "queued" || r.status === "running")) return false;
  const failed = runs.find((r) => r.status === "failed");
  if (failed) {
    await finish(db, d, now, { status: "failed", reason: "generation_failed", error: failed.error ?? "Generation failed" });
    return true;
  }
  const [report] = await db.select().from(reports).where(eq(reports.id, d.reportId));
  if (!report) {
    await finish(db, d, now, { status: "failed", reason: "configuration", error: "Report no longer exists" });
    return true;
  }
  const period = d.period as ReportPeriod;
  const distribution = readDistribution(report);

  // Safety rules: provisional figures (unless explicitly allowed) and unreviewed AI drafts are never sent (R-VW-1, R-RP-5).
  const provisional = runs.some((r) => (r.dataState as { provisional?: boolean } | null)?.provisional !== false);
  if (!deliveryMayIncludeProvisional(provisional, distribution)) {
    await finish(db, d, now, { status: "blocked", reason: "provisional_data" });
    return true;
  }
  const pending = await db
    .select({ payload: aiPayloadLogs.payload })
    .from(reportAiDrafts)
    .leftJoin(aiPayloadLogs, eq(aiPayloadLogs.id, reportAiDrafts.payloadLogId))
    .where(and(eq(reportAiDrafts.reportId, report.id), eq(reportAiDrafts.status, "pending")));
  if (pending.some((p) => samePeriod(p.payload, period))) {
    await finish(db, d, now, { status: "blocked", reason: "ai_draft_not_reviewed" });
    return true;
  }
  // An automatic send acts on behalf of the person who set it up: that person must still be allowed to distribute.
  if (d.trigger !== "manual" && !(await mayPublish(db, d.requestedBy, d.projectId))) {
    await finish(db, d, now, { status: "blocked", reason: "not_authorised" });
    return true;
  }

  const formats = d.formats as DeliveryFormat[];
  const attachments: ReportMail["attachments"] = [];
  const files: ReportDeliveryRow["files"] = [];
  const linkTargets: { runId: string; format: LinkFormat; name: string }[] = [];
  for (const r of runs) {
    const format = formatOfFileName(r.fileName);
    if (formats.includes(format) && r.file && r.fileName) {
      attachments.push({ filename: r.fileName, content: r.file, contentType: MIME[format] });
      linkTargets.push({ runId: r.id, format, name: r.fileName });
      files.push({ name: r.fileName, format, sha256: r.fileSha256 ?? sha256(r.file), size: r.file.length });
    }
    if (r.pdfRequested) {
      if (!r.pdfFile || !r.pdfFileName) {
        await finish(db, d, now, { status: "failed", reason: "pdf_unavailable", error: JSON.stringify(r.warnings).slice(0, 300) });
        return true;
      }
      attachments.push({ filename: r.pdfFileName, content: r.pdfFile, contentType: PDF_MIME });
      linkTargets.push({ runId: r.id, format: "pdf", name: r.pdfFileName });
      files.push({ name: r.pdfFileName, format: "pdf", sha256: r.pdfSha256 ?? sha256(r.pdfFile), size: r.pdfFile.length });
    }
  }
  const userAddresses = await userRecipientAddresses(db, distribution?.recipientUserIds ?? [], d.projectId);
  const recipients = [...new Set([...(d.recipients ?? []), ...userAddresses])].filter((x) => recipientSchema.safeParse(x).success);
  if (!recipients.length) {
    await finish(db, d, now, { status: "failed", reason: "no_recipients" });
    return true;
  }
  if (!attachments.length) {
    await finish(db, d, now, { status: "failed", reason: "no_file" });
    return true;
  }
  if (!deps.mailer) {
    await finish(db, d, now, { status: "failed", reason: "mail_not_configured" });
    return true;
  }
  const env = deps.env ?? process.env;
  const total = attachments.reduce((a, x) => a + x.content.length, 0);
  // Too large for the mail server: the e-mail carries signed, expiring links to the same files instead.
  const useLinks = total > attachMaxBytes(env);
  let links: { name: string; url: string }[] = [];
  let linksExpire: Date | null = null;
  if (useLinks) {
    const baseUrl = env.APP_BASE_URL?.trim();
    if (!baseUrl) {
      await finish(db, d, now, { status: "failed", reason: "attachment_too_large", error: `${total} bytes and no APP_BASE_URL for download links`, files });
      return true;
    }
    linksExpire = new Date(now.getTime() + linkTtlHours(env) * 3_600_000);
    const expiresAt = linksExpire;
    try {
      links = linkTargets.map((t) => ({ name: t.name, url: reportLinkUrl(baseUrl, { runId: t.runId, format: t.format, expiresAt }, env.SECRET_KEY) }));
    } catch (err) {
      await finish(db, d, now, { status: "failed", reason: "attachment_too_large", error: (err as Error).message, files });
      return true;
    }
  }

  const parameters = { ...reportParametersSchema.parse(report.parameters), period };
  // E-mails stay in French or English (ADR-0030): a Malagasy report is announced in French, with its language stated.
  const L = mailMessages(parameters.locale);
  const reportLocale = toReportLocale(parameters.locale);
  const languageLine = mailLocaleOf(reportLocale) === reportLocale ? [] : [L.fileLanguage(REPORT_LANGUAGE_NAMES[mailLocaleOf(reportLocale)][reportLocale])];
  const submissions = await countBasisSubmissions(db, report, parameters).catch(() => null);
  const asOf = (runs[0]?.dataState as { dataAsOf?: string } | null)?.dataAsOf;
  const fileLines = useLinks
    ? [L.links((linksExpire as Date).toISOString().slice(0, 10)), ...links.map((l) => `- ${l.name} : ${l.url}`)]
    : [L.attachments(attachments.map((a) => a.filename).join(", "))];
  const text = [
    L.greeting,
    "",
    useLinks ? L.introLinks(report.title, period.label, period.start, period.end) : L.intro(report.title, period.label, period.start, period.end),
    ...(provisional ? ["", L.provisional] : []),
    L.basis(!provisional, submissions),
    ...(asOf ? [L.asOf(asOf.slice(0, 10))] : []),
    ...languageLine,
    "",
    ...fileLines,
    "",
    L.footer,
  ].join("\n");
  try {
    await deps.mailer.send({
      bcc: recipients,
      subject: L.subject(report.title, period.label).replace(/[\r\n]+/g, " "),
      text,
      attachments: useLinks ? [] : attachments,
    });
  } catch (err) {
    const attempts = d.attempts + 1;
    const message = (err as Error).message ?? "SMTP error";
    if (attempts < MAX_ATTEMPTS) {
      const wait = RETRY_SECONDS[Math.min(attempts - 1, RETRY_SECONDS.length - 1)] as number;
      await finish(db, d, now, { status: "retry_wait", reason: "mail_error", error: message, attempts, retryAt: new Date(now.getTime() + wait * 1000), recipients });
    } else {
      await finish(db, d, now, { status: "failed", reason: "mail_error", error: message, attempts, recipients });
    }
    return true;
  }
  await finish(db, d, now, { status: "sent", files, attempts: d.attempts + 1, recipients, links: useLinks });
  return true;
}

async function mayPublish(db: Db, userId: string | null, projectId: string): Promise<boolean> {
  if (!userId) return false;
  const { loadSessionUser, requireProject } = await import("@mdp/db");
  const user = await loadSessionUser(db, userId);
  if (!user) return false;
  try {
    await requireProject(db, user, projectId, "report:publish");
    return true;
  } catch {
    return false;
  }
}

/** Largest total size of the attachments of one e-mail, from REPORT_MAIL_ATTACH_MAX_MB (8 MB by default). */
export function attachMaxBytes(env: Record<string, string | undefined> = process.env): number {
  const mb = Number(env.REPORT_MAIL_ATTACH_MAX_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_ATTACH_MAX_MB) * 1024 * 1024;
}

/** Safety rule on provisional figures: they leave the platform only when the distribution explicitly allows it. */
export function deliveryMayIncludeProvisional(provisional: boolean, distribution: Pick<Distribution, "allowProvisional"> | null): boolean {
  return !provisional || distribution?.allowProvisional === true;
}

/** Addresses of the user recipients: active users of the country who can still read the project. */
async function userRecipientAddresses(db: Db, ids: string[], projectId: string): Promise<string[]> {
  if (!ids.length) return [];
  const { loadSessionUser, requireProject } = await import("@mdp/db");
  const out: string[] = [];
  for (const id of ids) {
    const user = await loadSessionUser(db, id);
    if (!user || user.status !== "active") continue;
    try {
      await requireProject(db, user, projectId, "project:read");
      out.push(user.email.toLowerCase());
    } catch {
      // No longer a reader of the project: not a recipient any more.
    }
  }
  return out;
}
