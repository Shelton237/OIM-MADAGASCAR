import { and, desc, eq, inArray, sql } from "drizzle-orm";
import {
  auditActor,
  compositionsForScope,
  projects,
  recordAudit,
  reportAiDrafts,
  reportRuns,
  reports,
  reportTemplates,
  ServiceError,
  type Db,
  type ReportRow,
  type ReportRunRow,
  type ReportTemplateRow,
  type RequestContext,
} from "@mdp/db";
import {
  reportParametersSchema,
  type ReportFormat,
  type ReportParameters,
} from "@mdp/shared";
import { actorById } from "../audit";
import { sha256 } from "../crypto";
import { fail, notFound } from "../errors";
import { getProviders } from "../providers";
import { buildRenderModel } from "./data";
import { docSections, previewAll } from "./preview";
import { renderDocument } from "./render";
import { indicatorCodesOf, inspectTemplate, type Placeholder } from "./template";

export const MAX_TEMPLATE_BYTES = 10 * 1024 * 1024;

export const MIME: Record<ReportFormat, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export function templateView(t: Omit<ReportTemplateRow, "content">) {
  return {
    id: t.id,
    name: t.name,
    format: t.format,
    version: t.version,
    sha256: t.sha256,
    sizeBytes: t.sizeBytes,
    placeholders: t.placeholders,
    active: t.active,
    uploadedBy: t.uploadedBy,
    createdAt: t.createdAt,
  };
}

const templateColumns = {
  id: reportTemplates.id,
  countryId: reportTemplates.countryId,
  name: reportTemplates.name,
  format: reportTemplates.format,
  version: reportTemplates.version,
  sha256: reportTemplates.sha256,
  sizeBytes: reportTemplates.sizeBytes,
  placeholders: reportTemplates.placeholders,
  active: reportTemplates.active,
  uploadedBy: reportTemplates.uploadedBy,
  createdAt: reportTemplates.createdAt,
};

export function formatFromFileName(fileName: string): ReportFormat {
  const ext = fileName.toLowerCase().split(".").pop();
  if (ext === "docx" || ext === "xlsx") return ext;
  throw fail("unsupported_format", "validation_failed", "Only .docx and .xlsx templates are accepted (macro-enabled files are refused)");
}

/** Administrator upload (R-RP-1). A new upload under an existing name creates the next version; older versions stay usable. */
export async function uploadTemplate(db: Db, ctx: RequestContext, input: { name: string; fileName: string; content: Buffer }) {
  if (input.content.length === 0 || input.content.length > MAX_TEMPLATE_BYTES) {
    throw fail("invalid_template", "validation_failed", `Template size must be between 1 byte and ${MAX_TEMPLATE_BYTES} bytes`);
  }
  const format = formatFromFileName(input.fileName);
  const placeholders = await inspectTemplate(format, input.content);
  return db.transaction(async (tx) => {
    // Serialise uploads of the same name so version numbers stay consecutive.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"report_template:" + ctx.actor.countryId + ":" + input.name}))`);
    const [last] = await tx
      .select({ v: sql<number>`coalesce(max(${reportTemplates.version}), 0)::int` })
      .from(reportTemplates)
      .where(and(eq(reportTemplates.countryId, ctx.actor.countryId), eq(reportTemplates.name, input.name)));
    const [row] = await tx
      .insert(reportTemplates)
      .values({
        countryId: ctx.actor.countryId,
        name: input.name,
        format,
        version: (last?.v ?? 0) + 1,
        content: input.content,
        sha256: sha256(input.content),
        sizeBytes: input.content.length,
        placeholders,
        uploadedBy: ctx.actor.id,
      })
      .returning();
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: ctx.actor.countryId,
      action: "report_template.upload",
      entityType: "report_template",
      entityId: row!.id,
      next: { name: row!.name, format, version: row!.version, sha256: row!.sha256, placeholderCount: placeholders.length },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return templateView(row!);
  });
}

export async function listTemplates(db: Db, countryId: string, opts: { activeOnly?: boolean } = {}) {
  const conds = [eq(reportTemplates.countryId, countryId)];
  if (opts.activeOnly) conds.push(eq(reportTemplates.active, true));
  const rows = await db.select(templateColumns).from(reportTemplates).where(and(...conds)).orderBy(reportTemplates.name, desc(reportTemplates.version));
  return rows.map(templateView);
}

export async function getTemplate(db: Db, countryId: string, id: string) {
  const [row] = await db.select(templateColumns).from(reportTemplates).where(and(eq(reportTemplates.id, id), eq(reportTemplates.countryId, countryId)));
  if (!row) throw notFound("Template");
  return row;
}

export async function getTemplateFile(db: Db, countryId: string, id: string) {
  const [row] = await db.select().from(reportTemplates).where(and(eq(reportTemplates.id, id), eq(reportTemplates.countryId, countryId)));
  if (!row) throw notFound("Template");
  return row;
}

export async function updateTemplate(db: Db, ctx: RequestContext, id: string, patch: { name?: string; active?: boolean }) {
  const current = await getTemplate(db, ctx.actor.countryId, id);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(reportTemplates)
      .set({ ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.active !== undefined ? { active: patch.active } : {}) })
      .where(eq(reportTemplates.id, id))
      .returning(templateColumns);
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: ctx.actor.countryId,
      action: "report_template.update",
      entityType: "report_template",
      entityId: id,
      previous: { name: current.name, active: current.active },
      next: { name: row!.name, active: row!.active },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return templateView(row!);
  });
}

// ------------------------------------------------------------------ reports and versions

export function reportView(r: ReportRow) {
  return { id: r.id, projectId: r.projectId, templateId: r.templateId, title: r.title, parameters: r.parameters, createdBy: r.createdBy, createdAt: r.createdAt, updatedAt: r.updatedAt };
}

export function runView(r: Omit<ReportRunRow, "file">) {
  return {
    id: r.id,
    reportId: r.reportId,
    versionNo: r.versionNo,
    templateId: r.templateId,
    templateSha256: r.templateSha256,
    parameters: r.parameters,
    dataState: r.dataState,
    status: r.status,
    fileName: r.fileName,
    fileSha256: r.fileSha256,
    fileSize: r.fileSize,
    warnings: r.warnings,
    aiDraftIds: r.aiDraftIds,
    includePendingDrafts: r.includePendingDrafts,
    error: r.error,
    requestedBy: r.requestedBy,
    createdAt: r.createdAt,
    startedAt: r.startedAt,
    finishedAt: r.finishedAt,
  };
}

export async function createReport(db: Db, ctx: RequestContext, input: { projectId: string; templateId: string; title: string; parameters: ReportParameters }) {
  const [project] = await db.select().from(projects).where(and(eq(projects.id, input.projectId), eq(projects.countryId, ctx.actor.countryId)));
  if (!project) throw notFound("Project");
  const template = await getTemplate(db, ctx.actor.countryId, input.templateId);
  if (!template.active) throw fail("template_inactive", "conflict", "This template is not active");
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(reports)
      .values({ countryId: ctx.actor.countryId, projectId: project.id, templateId: template.id, title: input.title, parameters: input.parameters, createdBy: ctx.actor.id })
      .returning();
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: ctx.actor.countryId,
      projectId: project.id,
      action: "report.create",
      entityType: "report",
      entityId: row!.id,
      next: { title: input.title, templateId: template.id, parameters: input.parameters },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return reportView(row!);
  });
}

export async function getReport(db: Db, countryId: string, id: string): Promise<ReportRow> {
  const [row] = await db.select().from(reports).where(and(eq(reports.id, id), eq(reports.countryId, countryId)));
  if (!row) throw notFound("Report");
  return row;
}

export async function listReports(db: Db, countryId: string, projectIds: string[] | "all", projectId?: string) {
  const conds = [eq(reports.countryId, countryId)];
  if (projectId) conds.push(eq(reports.projectId, projectId));
  if (projectIds !== "all") conds.push(projectIds.length ? inArray(reports.projectId, projectIds) : sql`false`);
  const rows = await db.select().from(reports).where(and(...conds)).orderBy(desc(reports.createdAt)).limit(200);
  return rows.map(reportView);
}

/** Sections derived from the placeholders of the template (R-RP-1). */
export async function reportSections(db: Db, report: ReportRow) {
  const tpl = await getTemplate(db, report.countryId, report.templateId);
  const placeholders = tpl.placeholders as Placeholder[];
  return placeholders.map((p) => ({
    id: p.name,
    title: p.name,
    kind: p.kind === "narrative" ? "ai_draft" : p.kind === "other" ? "unknown" : "generated",
    placeholder: p.name,
  }));
}

/** Queues a new version. Generation itself runs in the worker (processNextReportRun). */
export async function requestRun(db: Db, ctx: RequestContext, reportId: string, input: { parameters?: ReportParameters; includePendingDrafts?: boolean }) {
  const report = await getReport(db, ctx.actor.countryId, reportId);
  const tpl = await getTemplate(db, ctx.actor.countryId, report.templateId);
  const parameters = input.parameters ?? reportParametersSchema.parse(report.parameters);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM reports WHERE id = ${reportId} FOR UPDATE`);
    const [last] = await tx.select({ v: sql<number>`coalesce(max(${reportRuns.versionNo}), 0)::int` }).from(reportRuns).where(eq(reportRuns.reportId, reportId));
    const [row] = await tx
      .insert(reportRuns)
      .values({
        reportId,
        versionNo: (last?.v ?? 0) + 1,
        templateId: tpl.id,
        templateSha256: tpl.sha256,
        parameters,
        includePendingDrafts: input.includePendingDrafts ?? false,
        requestedBy: ctx.actor.id,
      })
      .returning();
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: ctx.actor.countryId,
      projectId: report.projectId,
      action: "report.generate.request",
      entityType: "report_run",
      entityId: row!.id,
      next: { reportId, versionNo: row!.versionNo, parameters, includePendingDrafts: row!.includePendingDrafts },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return runView(row!);
  });
}

export async function listRuns(db: Db, reportId: string) {
  const rows = await db.select().from(reportRuns).where(eq(reportRuns.reportId, reportId)).orderBy(desc(reportRuns.versionNo));
  return rows.map(({ file: _f, ...r }) => runView(r));
}

/** A version by its id alone (download links of the Reports screen carry only the version id). */
export async function getRunById(db: Db, runId: string): Promise<ReportRunRow> {
  const [row] = await db.select().from(reportRuns).where(eq(reportRuns.id, runId));
  if (!row) throw notFound("Report version");
  return row;
}

export async function getRun(db: Db, reportId: string, runId: string): Promise<ReportRunRow> {
  const [row] = await db.select().from(reportRuns).where(and(eq(reportRuns.id, runId), eq(reportRuns.reportId, reportId)));
  if (!row) throw notFound("Report version");
  return row;
}

const STALE_MINUTES = 15;

async function claimRun(db: Db, now: Date): Promise<ReportRunRow | null> {
  return db.transaction(async (tx) => {
    const stale = new Date(now.getTime() - STALE_MINUTES * 60_000);
    const [pick] = await tx
      .select({ id: reportRuns.id })
      .from(reportRuns)
      .where(sql`${reportRuns.status} = 'queued' OR (${reportRuns.status} = 'running' AND ${reportRuns.startedAt} < ${stale})`)
      .orderBy(reportRuns.createdAt)
      .limit(1)
      .for("update", { skipLocked: true });
    if (!pick) return null;
    const [row] = await tx.update(reportRuns).set({ status: "running", startedAt: now }).where(eq(reportRuns.id, pick.id)).returning();
    return row ?? null;
  });
}

/** Claims and generates one version. Returns its id, or null when the queue is empty. */
export async function processNextReportRun(db: Db, now: () => Date = () => new Date()): Promise<string | null> {
  const run = await claimRun(db, now());
  if (!run) return null;
  try {
    await generate(db, run, now);
  } catch (err) {
    const message = err instanceof ServiceError ? `${err.message}${err.details ? ` ${JSON.stringify(err.details)}` : ""}` : (err as Error).message;
    await db.update(reportRuns).set({ status: "failed", error: message.slice(0, 1000), finishedAt: now() }).where(eq(reportRuns.id, run.id));
    await recordAudit(db, { actor: await actorById(db, run.requestedBy), action: "report.generate.failed", entityType: "report_run", entityId: run.id, next: { error: message.slice(0, 300) } });
  }
  return run.id;
}

function fileSlug(s: string): string {
  return s.normalize("NFKD").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "report";
}

async function generate(db: Db, run: ReportRunRow, now: () => Date): Promise<void> {
  const [report] = await db.select().from(reports).where(eq(reports.id, run.reportId));
  const [template] = await db.select().from(reportTemplates).where(eq(reportTemplates.id, run.templateId));
  const [project] = report ? await db.select().from(projects).where(eq(projects.id, report.projectId)) : [];
  if (!report || !template || !project) throw new Error("Report, template or project no longer exists");
  const parameters = reportParametersSchema.parse(run.parameters);

  const referenced = indicatorCodesOf(template.placeholders as Placeholder[]);
  const result = await getProviders().indicators.getValues({
    projectId: project.id,
    period: parameters.period,
    geographyCodes: parameters.geographyCodes,
    // Without an explicit list, fetch what the template refers to (this is how breakdown indicators are reached).
    indicatorCodes: parameters.indicatorCodes ?? (referenced.length ? referenced : undefined),
    states: parameters.states,
  });
  const drafts = (await db.select().from(reportAiDrafts).where(eq(reportAiDrafts.reportId, report.id)).orderBy(reportAiDrafts.createdAt, reportAiDrafts.id)).map((d) => ({
    id: d.id,
    sectionKey: d.sectionKey,
    text: d.text,
    status: d.status as "pending" | "accepted" | "edited" | "rejected",
  }));
  // Traceability (ADR-0019): which batches, in which composition, feed the figures of this version.
  const datasets = await compositionsForScope(db, { projectId: project.id, states: parameters.states, from: parameters.period.start, to: parameters.period.end });
  const model = buildRenderModel({
    title: report.title,
    versionNo: run.versionNo,
    project: { name: project.name, code: project.code },
    parameters,
    result,
    drafts,
    includePendingDrafts: run.includePendingDrafts,
    datasets,
  });
  // Narrative sections of the project layout (the 10 sections of the Reports screen) for templates that loop over them.
  if ((template.placeholders as Placeholder[]).some((p) => p.name === "report_sections")) {
    const previews = await previewAll(db, report, parameters);
    model.data.report_sections = previews ? docSections(previews) : [];
    model.knownTags.add("report_sections");
  }
  const format = template.format as ReportFormat;
  const out = await renderDocument(format, template.content, model);
  const fileName = `${fileSlug(report.title)}-v${run.versionNo}.${format}`;
  const warnings = [
    ...out.missing.map((m) => ({ code: "placeholder_without_data", placeholder: m })),
    ...(model.dataState.provisional ? [{ code: "provisional_data" }] : []),
  ];
  await db.transaction(async (tx) => {
    await tx
      .update(reportRuns)
      .set({
        status: "succeeded",
        file: out.file,
        fileName,
        fileSha256: sha256(out.file),
        fileSize: out.file.length,
        dataState: model.dataState,
        warnings,
        aiDraftIds: model.usedDraftIds,
        finishedAt: now(),
        error: null,
      })
      .where(eq(reportRuns.id, run.id));
    await recordAudit(tx, {
      actor: await actorById(tx, run.requestedBy),
      countryId: report.countryId,
      projectId: report.projectId,
      action: "report.generate.complete",
      entityType: "report_run",
      entityId: run.id,
      next: {
        reportId: report.id, versionNo: run.versionNo, fileSha256: sha256(out.file), valuesSha256: model.dataState.valuesSha256, provisional: model.dataState.provisional,
        datasets: model.dataState.datasets.map((d) => ({ id: d.datasetId, code: d.code, sha256: d.sha256 })),
      },
    });
  });
}
