import { and, desc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import {
  aiPayloadLogs,
  auditActor,
  assertAnalysisAllowed,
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
  REPORT_FORMATS,
  reportParametersSchema,
  type ReportFormat,
  type ReportParameters,
} from "@mdp/shared";
import { actorById } from "../audit";
import { sha256 } from "../crypto";
import { fail, notFound } from "../errors";
import { getProviders, type ReportAlert, type ValuesResult } from "../providers";
import type { FetchLike } from "../urls";
import { ChartRegistry, readChartStyle, resolveTemplateCharts } from "./charts";
import { previousPeriod } from "./compare";
import { buildRenderModel } from "./data";
import { GotenbergPdfConverter, pdfConverterFromEnv, pdfServiceUrl, type PdfConverter } from "./pdf";
import { docSections, previewAll, samePeriod } from "./preview";
import { renderDocument } from "./render";
import { indicatorCodesOf, inspectTemplate, observedDayCodesOf, previousPeriodCodesOf, type Placeholder } from "./template";

export const MAX_TEMPLATE_BYTES = 10 * 1024 * 1024;

export const MIME: Record<ReportFormat, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** Office format of a generated file from its name (`report-v3.pptx`); Word when the name says nothing. */
export function formatOfFileName(fileName: string | null | undefined): ReportFormat {
  const ext = (fileName ?? "").toLowerCase().split(".").pop();
  return (REPORT_FORMATS as readonly string[]).includes(ext ?? "") ? (ext as ReportFormat) : "docx";
}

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
  if (ext && (REPORT_FORMATS as readonly string[]).includes(ext)) return ext as ReportFormat;
  throw fail("unsupported_format", "validation_failed", "Only .docx, .xlsx and .pptx templates are accepted (macro-enabled files are refused)");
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

export function runView(r: Omit<ReportRunRow, "file" | "pdfFile">) {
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
    pdfRequested: r.pdfRequested,
    pdfFileName: r.pdfFileName,
    pdfSha256: r.pdfSha256,
    deliveryId: r.deliveryId,
  };
}

export async function createReport(db: Db, ctx: RequestContext, input: { projectId: string; templateId: string; title: string; parameters: ReportParameters }) {
  const [project] = await db.select().from(projects).where(and(eq(projects.id, input.projectId), eq(projects.countryId, ctx.actor.countryId)));
  if (!project) throw notFound("Project");
  const template = await getTemplate(db, ctx.actor.countryId, input.templateId);
  if (!template.active) throw fail("template_inactive", "conflict", "This template is not active");
  // Analysis after validation (ADR-0025): the project may require validated data only.
  await assertAnalysisAllowed(db, project.id, input.parameters.states);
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

/**
 * Inserts a version in the queue inside a transaction (the report row is locked so version numbers stay consecutive).
 * Used by the screen (requestRun) and by deliveries; the caller writes the audit event.
 */
export async function insertRun(
  tx: Db,
  input: {
    reportId: string;
    template: { id: string; sha256: string };
    parameters: ReportParameters;
    includePendingDrafts?: boolean;
    pdfRequested?: boolean;
    deliveryId?: string | null;
    requestedBy: string | null;
  },
): Promise<ReportRunRow> {
  await tx.execute(sql`SELECT 1 FROM reports WHERE id = ${input.reportId} FOR UPDATE`);
  const [last] = await tx.select({ v: sql<number>`coalesce(max(${reportRuns.versionNo}), 0)::int` }).from(reportRuns).where(eq(reportRuns.reportId, input.reportId));
  const [row] = await tx
    .insert(reportRuns)
    .values({
      reportId: input.reportId,
      versionNo: (last?.v ?? 0) + 1,
      templateId: input.template.id,
      templateSha256: input.template.sha256,
      parameters: input.parameters,
      includePendingDrafts: input.includePendingDrafts ?? false,
      pdfRequested: input.pdfRequested ?? false,
      deliveryId: input.deliveryId ?? null,
      requestedBy: input.requestedBy,
    })
    .returning();
  return row!;
}

/**
 * Queues a new version. Generation itself runs in the worker (processNextReportRun). `pdf`: also convert the file to PDF
 * (refused with 409 `pdf_unavailable` when no conversion service is configured).
 */
export async function requestRun(
  db: Db,
  ctx: RequestContext,
  reportId: string,
  input: { parameters?: ReportParameters; includePendingDrafts?: boolean; pdf?: boolean },
  env: Record<string, string | undefined> = process.env,
) {
  const report = await getReport(db, ctx.actor.countryId, reportId);
  const tpl = await getTemplate(db, ctx.actor.countryId, report.templateId);
  const parameters = input.parameters ?? reportParametersSchema.parse(report.parameters);
  if (input.pdf && !pdfServiceUrl(env)) throw fail("pdf_unavailable", "conflict", "PDF conversion is not configured on this platform");
  // Analysis after validation (ADR-0025): refused while the requested states are not validated, when the project requires it.
  await assertAnalysisAllowed(db, report.projectId, parameters.states);
  return db.transaction(async (tx) => {
    const row = await insertRun(tx as unknown as Db, {
      reportId,
      template: tpl,
      parameters,
      includePendingDrafts: input.includePendingDrafts,
      pdfRequested: input.pdf ?? false,
      requestedBy: ctx.actor.id,
    });
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: ctx.actor.countryId,
      projectId: report.projectId,
      action: "report.generate.request",
      entityType: "report_run",
      entityId: row.id,
      next: { reportId, versionNo: row.versionNo, parameters, includePendingDrafts: row.includePendingDrafts, pdf: row.pdfRequested },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return runView(row);
  });
}

export async function listRuns(db: Db, reportId: string) {
  const rows = await db.select().from(reportRuns).where(eq(reportRuns.reportId, reportId)).orderBy(desc(reportRuns.versionNo));
  return rows.map(({ file: _f, ...r }) => runView(r));
}

/**
 * Versions of every report of the given projects, most recent first, each with the report and the project it belongs
 * to. The files are not read: they stay behind the audited download route.
 */
export async function listAllRuns(db: Db, countryId: string, projectIds: string[] | "all", page: { limit: number; offset: number }) {
  const conds = [eq(reports.countryId, countryId)];
  if (projectIds !== "all") conds.push(projectIds.length ? inArray(reports.projectId, projectIds) : sql`false`);
  const where = and(...conds);
  const { file: _f, pdfFile: _p, ...run } = getTableColumns(reportRuns);
  const rows = await db
    .select({ run, reportTitle: reports.title, projectId: reports.projectId, projectName: projects.name, templateName: reportTemplates.name })
    .from(reportRuns)
    .innerJoin(reports, eq(reports.id, reportRuns.reportId))
    .innerJoin(projects, eq(projects.id, reports.projectId))
    .innerJoin(reportTemplates, eq(reportTemplates.id, reportRuns.templateId))
    .where(where)
    .orderBy(desc(reportRuns.createdAt), desc(reportRuns.id))
    .limit(page.limit)
    .offset(page.offset);
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(reportRuns)
    .innerJoin(reports, eq(reports.id, reportRuns.reportId))
    .where(where);
  return { items: rows.map((r) => ({ ...r, run: runView(r.run) })), total: count?.n ?? 0 };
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

/** What a generation needs from outside: the HTTP client and the PDF converter (PDF_CONVERTER_URL by default). */
export interface ReportRunDeps {
  fetch?: FetchLike;
  /** Base URL of a Gotenberg-compatible service; undefined = read PDF_CONVERTER_URL, null = disabled. */
  pdfUrl?: string | null;
  /** Converter to use instead of the URL (tests, another implementation); null = disabled. Wins over `pdfUrl`. */
  pdfConverter?: PdfConverter | null;
}

function converterOf(deps: ReportRunDeps): PdfConverter | null {
  if (deps.pdfConverter !== undefined) return deps.pdfConverter;
  if (deps.pdfUrl === undefined) return pdfConverterFromEnv(process.env, deps.fetch);
  return deps.pdfUrl ? new GotenbergPdfConverter({ url: deps.pdfUrl, fetch: deps.fetch }) : null;
}

/** Claims and generates one version. Returns its id, or null when the queue is empty. */
export async function processNextReportRun(db: Db, now: () => Date = () => new Date(), deps: ReportRunDeps = {}): Promise<string | null> {
  const run = await claimRun(db, now());
  if (!run) return null;
  try {
    await generate(db, run, now, deps);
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

async function generate(db: Db, run: ReportRunRow, now: () => Date, deps: ReportRunDeps = {}): Promise<void> {
  const [report] = await db.select().from(reports).where(eq(reports.id, run.reportId));
  const [template] = await db.select().from(reportTemplates).where(eq(reportTemplates.id, run.templateId));
  const [project] = report ? await db.select().from(projects).where(eq(projects.id, report.projectId)) : [];
  if (!report || !template || !project) throw new Error("Report, template or project no longer exists");
  const parameters = reportParametersSchema.parse(run.parameters);
  const placeholders = template.placeholders as Placeholder[];
  const names = new Set(placeholders.map((p) => p.name));

  const referenced = indicatorCodesOf(placeholders);
  const result = await getProviders().indicators.getValues({
    projectId: project.id,
    period: parameters.period,
    geographyCodes: parameters.geographyCodes,
    // Without an explicit list, fetch what the template refers to (this is how breakdown indicators are reached).
    indicatorCodes: parameters.indicatorCodes ?? (referenced.length ? referenced : undefined),
    states: parameters.states,
  });

  // Previous period (N-1), only when the template compares with it: same states, scope and indicators.
  const prevCodes = previousPeriodCodesOf(placeholders);
  let previous: { period: ReportParameters["period"]; result: ValuesResult } | null = null;
  if (prevCodes.length || [...names].some((n) => n.startsWith("period.prev."))) {
    const period = previousPeriod(parameters.period);
    previous = {
      period,
      result: await getProviders().indicators.getValues({
        projectId: project.id,
        period,
        geographyCodes: parameters.geographyCodes,
        indicatorCodes: prevCodes.length ? prevCodes : (parameters.indicatorCodes ?? (referenced.length ? referenced : undefined)),
        states: parameters.states,
      }),
    };
  }

  // Alerts of the period, only when the template lists them.
  let alerts: ReportAlert[] | null = null;
  if (names.has("alerts") || names.has("alerts.count")) {
    alerts = (await getProviders().report.getAlerts?.({ projectId: project.id, period: parameters.period, locale: parameters.locale })) ?? [];
  }

  // A version generated for an automatic delivery only carries AI drafts written for its own period.
  const automatic = Boolean(run.deliveryId);
  const draftRows = await db
    .select({ d: reportAiDrafts, payload: aiPayloadLogs.payload })
    .from(reportAiDrafts)
    .leftJoin(aiPayloadLogs, eq(aiPayloadLogs.id, reportAiDrafts.payloadLogId))
    .where(eq(reportAiDrafts.reportId, report.id))
    .orderBy(reportAiDrafts.createdAt, reportAiDrafts.id);
  const drafts = draftRows
    .filter((r) => !automatic || samePeriod(r.payload, parameters.period))
    .map(({ d }) => ({
      id: d.id,
      sectionKey: d.sectionKey,
      text: d.text,
      status: d.status as "pending" | "accepted" | "edited" | "rejected",
    }));
  // Kinds of the indicators (a count is its own reference population for {ind.CODE.n} and {n}); optional provider method.
  const kinds: Record<string, "count" | "sum" | "ratio" | "breakdown"> = {};
  for (const ind of (await getProviders().report.listIndicators?.({ projectId: project.id, locale: parameters.locale })) ?? []) kinds[ind.code] = ind.kind;
  // Daily series of the indicators whose average per observed day the template shows.
  const dailySeries: Record<string, { x: string; y: number | null }[]> = {};
  const observedCodes = observedDayCodesOf(placeholders);
  if (observedCodes.length) {
    const r = await getProviders().report.getSeries({ projectId: project.id, period: parameters.period, indicatorCodes: observedCodes, states: parameters.states });
    for (const sr of r.series) dailySeries[sr.code] = sr.points;
    for (const code of observedCodes) dailySeries[code] ??= [];
  }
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
    previous,
    alerts,
    indicatorKinds: kinds,
    dailySeries,
  });

  // Native charts ({chart.*} tags and the figures of the layout), coloured with the project palette.
  const registry = new ChartRegistry(model.charts);
  const style = readChartStyle(project.settings);
  const chartTags = placeholders.filter((p) => p.kind === "chart" || p.name.startsWith("chart.")).map((p) => p.name);
  if (chartTags.length) {
    const resolved = await resolveTemplateCharts({
      tags: chartTags,
      data: model.data,
      parameters,
      style,
      registry,
      series: (codes, site) => getProviders().report.getSeries({ projectId: project.id, period: parameters.period, indicatorCodes: codes, siteCode: site, states: parameters.states }),
    });
    for (const tag of resolved) model.knownTags.add(tag);
  }
  // Narrative sections of the project layout (the 10 sections of the Reports screen) for templates that loop over them.
  if (names.has("report_sections")) {
    const previews = await previewAll(db, report, parameters, { draftsOfPeriodOnly: automatic });
    model.data.report_sections = previews ? docSections(previews, parameters.locale, { registry, style }) : [];
    model.knownTags.add("report_sections");
  }
  const format = template.format as ReportFormat;
  const out = await renderDocument(format, template.content, model);
  const fileName = `${fileSlug(report.title)}-v${run.versionNo}.${format}`;
  const warnings: Record<string, unknown>[] = [
    ...out.missing.map((m) => ({ code: "placeholder_without_data", placeholder: m })),
    ...(model.dataState.provisional ? [{ code: "provisional_data" }] : []),
  ];

  // Optional PDF copy. A failure leaves the version usable (Word/Excel) and is reported as a warning.
  let pdf: { file: Buffer; name: string; sha256: string } | null = null;
  if (run.pdfRequested) {
    const converter = converterOf(deps);
    if (!converter) warnings.push({ code: "pdf_unavailable" });
    else {
      try {
        const file = await converter.convert({ fileName, content: out.file, contentType: MIME[format] });
        pdf = { file, name: fileName.replace(/\.(docx|xlsx|pptx)$/, ".pdf"), sha256: sha256(file) };
      } catch (err) {
        warnings.push({ code: "pdf_failed", message: (err as Error).message.slice(0, 300) });
      }
    }
  }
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
        pdfFile: pdf?.file ?? null,
        pdfFileName: pdf?.name ?? null,
        pdfSha256: pdf?.sha256 ?? null,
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
        reportId: report.id,
        versionNo: run.versionNo,
        fileSha256: sha256(out.file),
        valuesSha256: model.dataState.valuesSha256,
        provisional: model.dataState.provisional,
        datasets: model.dataState.datasets.map((d) => ({ id: d.datasetId, code: d.code, sha256: d.sha256 })),
        charts: model.charts.length,
        ...(run.pdfRequested ? { pdfSha256: pdf?.sha256 ?? null } : {}),
      },
    });
  });
}
