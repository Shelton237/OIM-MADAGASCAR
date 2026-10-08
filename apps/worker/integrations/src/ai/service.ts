import { and, desc, eq, sql } from "drizzle-orm";
import {
  aiPayloadLogs,
  aiProviders,
  auditActor,
  projectReportSettings,
  recordAudit,
  reportAiDrafts,
  type AiProviderRow,
  type Db,
  type ReportRow,
  type RequestContext,
} from "@mdp/db";
import { reportParametersSchema, type aiProviderInputSchema, type ReportParameters } from "@mdp/shared";
import type { z } from "zod";
import { decryptSecret, encryptSecret, secretHint, sha256, stableStringify } from "../crypto";
import { fail, notFound } from "../errors";
import { getProviders } from "../providers";
import { readLayoutOfProject } from "../reports/preview";
import { getReport, getTemplate } from "../reports/service";
import type { Placeholder } from "../reports/template";
import { assertOutboundUrl } from "../urls";
import { createChatCompletionsClient, parseDrafts, type AiClient } from "./client";
import { assertAggregateOnly, buildAiPayload, type AiPayload } from "./payload";

type ProviderInput = z.infer<typeof aiProviderInputSchema>;

export const defaultAiClient: AiClient = createChatCompletionsClient();

/** Provider settings as shown to the administrator: the key is write-only (R-NF-10). */
export function providerView(p: AiProviderRow | undefined) {
  if (!p) return { configured: false as const };
  return {
    configured: true as const,
    endpoint: p.endpoint,
    model: p.model,
    protocol: p.protocol,
    timeoutSeconds: p.timeoutSeconds,
    credentialsSet: Boolean(p.apiKeyEncrypted),
    credentialsHint: p.apiKeyHint,
    updatedAt: p.updatedAt,
  };
}

export async function getProvider(db: Db, countryId: string) {
  const [row] = await db.select().from(aiProviders).where(eq(aiProviders.countryId, countryId));
  return row;
}

export async function putProvider(db: Db, ctx: RequestContext, input: ProviderInput) {
  assertOutboundUrl(input.endpoint, "AI endpoint");
  const current = await getProvider(db, ctx.actor.countryId);
  const apiKey = input.apiKey === undefined ? { enc: current?.apiKeyEncrypted ?? null, hint: current?.apiKeyHint ?? null } : input.apiKey === null ? { enc: null, hint: null } : { enc: encryptSecret(input.apiKey), hint: secretHint(input.apiKey) };
  const values = {
    countryId: ctx.actor.countryId,
    endpoint: input.endpoint,
    model: input.model,
    protocol: input.protocol,
    timeoutSeconds: input.timeoutSeconds,
    apiKeyEncrypted: apiKey.enc,
    apiKeyHint: apiKey.hint,
    updatedBy: ctx.actor.id,
    updatedAt: new Date(),
  };
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(aiProviders).values(values).onConflictDoUpdate({ target: aiProviders.countryId, set: values }).returning();
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: ctx.actor.countryId,
      action: "ai.provider.update",
      entityType: "ai_provider",
      entityId: ctx.actor.countryId,
      previous: current ? { endpoint: current.endpoint, model: current.model, credentialsSet: Boolean(current.apiKeyEncrypted) } : null,
      next: { endpoint: row!.endpoint, model: row!.model, credentialsSet: Boolean(row!.apiKeyEncrypted), credentialsChanged: input.apiKey !== undefined },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return providerView(row);
  });
}

export async function isAiEnabled(db: Db, projectId: string): Promise<boolean> {
  const [row] = await db.select().from(projectReportSettings).where(eq(projectReportSettings.projectId, projectId));
  return row?.aiEnabled ?? false; // R-RP-5: disabled by default
}

export async function setProjectAi(db: Db, ctx: RequestContext, projectId: string, enabled: boolean) {
  const previous = await isAiEnabled(db, projectId);
  await db.transaction(async (tx) => {
    await tx
      .insert(projectReportSettings)
      .values({ projectId, aiEnabled: enabled, updatedBy: ctx.actor.id })
      .onConflictDoUpdate({ target: projectReportSettings.projectId, set: { aiEnabled: enabled, updatedBy: ctx.actor.id, updatedAt: new Date() } });
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: ctx.actor.countryId,
      projectId,
      action: "ai.project.toggle",
      entityType: "project",
      entityId: projectId,
      previous: { aiEnabled: previous },
      next: { aiEnabled: enabled },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
  });
  return { projectId, enabled };
}

interface PayloadScope {
  countryId: string;
  projectId: string;
  templateId: string;
  parameters: ReportParameters;
}

/** Sections that may receive an AI draft: `{ai.KEY}` fields of the template and layout sections flagged `ai`. */
async function narrativeKeys(db: Db, scope: PayloadScope, requested?: string[]): Promise<string[]> {
  const tpl = await getTemplate(db, scope.countryId, scope.templateId);
  const layout = await readLayoutOfProject(db, scope.projectId);
  const known = [...(tpl.placeholders as Placeholder[]).filter((p) => p.kind === "narrative").map((p) => p.name.slice(3)), ...(layout?.sections.filter((s) => s.ai).map((s) => s.key) ?? [])];
  const keys = requested ?? known;
  const unknown = keys.filter((k) => !known.includes(k));
  if (unknown.length) throw fail("unknown_section", "validation_failed", "These sections cannot receive an AI draft", { unknown });
  if (keys.length === 0) throw fail("no_narrative_section", "validation_failed", "The template has no {ai.KEY} placeholder and the layout no section open to AI drafts");
  return [...new Set(keys)].sort();
}

const switchKey = (projectId: string) => `report_ai_switch:${projectId}`;

/** The user's own switch of the Reports screen (off by default); it only matters once an administrator allowed AI for the project. */
async function isSwitchedOn(db: Db, countryId: string, projectId: string): Promise<boolean> {
  const res = await db.execute(sql`SELECT value FROM settings WHERE country_id = ${countryId}::uuid AND key = ${switchKey(projectId)}`);
  return (res.rows[0] as { value?: { enabled?: boolean } } | undefined)?.value?.enabled === true;
}

/**
 * What the Reports screen shows: `allowed` = the administrator allowed AI for the project (R-RP-5) and a provider is
 * configured; `enabled` = the switch of the screen, off by default. Nothing is sent unless both are true.
 */
export async function getAiSettings(db: Db, countryId: string, projectId: string) {
  const [provider, adminAllowed, on] = await Promise.all([getProvider(db, countryId), isAiEnabled(db, projectId), isSwitchedOn(db, countryId, projectId)]);
  const allowed = Boolean(provider) && adminAllowed;
  let host: string | null = null;
  if (provider) {
    try {
      host = new URL(provider.endpoint).host;
    } catch {
      host = provider.endpoint;
    }
  }
  return { allowed, enabled: allowed && on, provider: host, model: provider?.model ?? null };
}

/** Switch of a holder of report:draft; refused while AI is not allowed for the project (409). Audited. */
export async function setAiSettings(db: Db, ctx: RequestContext, projectId: string, enabled: boolean) {
  const countryId = ctx.actor.countryId;
  const current = await getAiSettings(db, countryId, projectId);
  if (enabled && !current.allowed) throw fail("ai_disabled", "conflict", "AI assistance is not allowed for this project (administrator setting and provider required)");
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`INSERT INTO settings (country_id, key, value) VALUES (${countryId}::uuid, ${switchKey(projectId)}, ${JSON.stringify({ enabled, by: ctx.actor.id })}::jsonb)
          ON CONFLICT (country_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    );
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId,
      projectId,
      action: "ai.project.toggle",
      entityType: "project",
      entityId: projectId,
      previous: { switch: current.enabled },
      next: { switch: enabled },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
  });
  return getAiSettings(db, countryId, projectId);
}

/** The exact payload that would be sent for a scope. Nothing is sent or logged by this call (R-RP-7: inspectable). */
export async function previewPayloadFor(db: Db, scope: PayloadScope, sections?: string[]) {
  if (!(await isAiEnabled(db, scope.projectId))) throw fail("ai_disabled", "conflict", "AI assistance is not enabled for this project");
  const provider = await getProvider(db, scope.countryId);
  if (!provider) throw fail("ai_not_configured", "conflict", "No AI provider is configured");
  if (!(await isSwitchedOn(db, scope.countryId, scope.projectId))) throw fail("ai_disabled", "conflict", "AI assistance is switched off (Reports screen switch)");
  const keys = await narrativeKeys(db, scope, sections);
  const result = await getProviders().indicators.getValues({
    projectId: scope.projectId,
    period: scope.parameters.period,
    geographyCodes: scope.parameters.geographyCodes,
    indicatorCodes: scope.parameters.indicatorCodes,
    states: scope.parameters.states,
  });
  const payload = buildAiPayload({ parameters: scope.parameters, result, sectionKeys: keys });
  return { provider: { endpoint: provider.endpoint, model: provider.model }, payload, payloadSha256: sha256(stableStringify(payload)), sections: keys };
}

export async function previewPayload(db: Db, report: ReportRow, sections?: string[]) {
  return previewPayloadFor(db, { countryId: report.countryId, projectId: report.projectId, templateId: report.templateId, parameters: reportParametersSchema.parse(report.parameters) }, sections);
}

/**
 * Sends the aggregates, stores the drafts as `pending`. The log row and its audit event are written BEFORE the
 * network call, so a request can never leave unrecorded. Drafts never enter a file until a human accepts or edits them.
 */
export async function requestDrafts(
  db: Db,
  ctx: RequestContext,
  reportId: string,
  input: { sections?: string[] },
  client: AiClient = defaultAiClient,
) {
  const report = await getReport(db, ctx.actor.countryId, reportId);
  const preview = await previewPayload(db, report, input.sections);
  const provider = (await getProvider(db, report.countryId))!;
  const payload: AiPayload = assertAggregateOnly(preview.payload); // last gate before the network

  const logId = await db.transaction(async (tx) => {
    const [log] = await tx
      .insert(aiPayloadLogs)
      .values({
        countryId: report.countryId,
        projectId: report.projectId,
        reportId,
        requestedBy: ctx.actor.id,
        endpoint: provider.endpoint,
        model: provider.model,
        payload,
        payloadSha256: preview.payloadSha256,
      })
      .returning({ id: aiPayloadLogs.id });
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: report.countryId,
      projectId: report.projectId,
      action: "ai.payload.send",
      entityType: "ai_payload_log",
      entityId: log!.id,
      next: { reportId, endpoint: provider.endpoint, model: provider.model, payloadSha256: preview.payloadSha256, sections: preview.sections },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return log!.id;
  });

  let answer: string;
  try {
    answer = await client.complete({
      endpoint: provider.endpoint,
      model: provider.model,
      apiKey: provider.apiKeyEncrypted ? decryptSecret(provider.apiKeyEncrypted) : null,
      timeoutSeconds: provider.timeoutSeconds,
      payload,
    });
  } catch (err) {
    const message = `AI provider call failed: ${(err as Error).message}`.slice(0, 300);
    await db.update(aiPayloadLogs).set({ status: "failed", error: message, completedAt: new Date() }).where(eq(aiPayloadLogs.id, logId));
    // The report is untouched: it stays generable without narration.
    throw fail("ai_provider_error", "internal", "The AI provider did not answer. The report can still be generated without narration.");
  }
  const texts = parseDrafts(answer, preview.sections);
  const keys = Object.keys(texts);
  await db.update(aiPayloadLogs).set({ status: keys.length ? "sent" : "failed", responseText: answer.slice(0, 50_000), error: keys.length ? null : "No usable text in the answer", completedAt: new Date() }).where(eq(aiPayloadLogs.id, logId));
  if (!keys.length) throw fail("ai_provider_error", "internal", "The AI provider answer could not be used");
  const drafts = await db
    .insert(reportAiDrafts)
    .values(keys.map((k) => ({ reportId, sectionKey: k, text: texts[k] as string, originalText: texts[k] as string, payloadLogId: logId, model: provider.model })))
    .returning();
  return { payloadLogId: logId, drafts: drafts.map(draftView) };
}

export function draftView(d: typeof reportAiDrafts.$inferSelect) {
  return {
    id: d.id,
    reportId: d.reportId,
    sectionKey: d.sectionKey,
    text: d.text,
    status: d.status,
    isDraft: true, // AI text is a draft until a human takes it over; the file keeps the mark
    model: d.model,
    payloadLogId: d.payloadLogId,
    createdAt: d.createdAt,
    reviewedBy: d.reviewedBy,
    reviewedAt: d.reviewedAt,
  };
}

export async function listDrafts(db: Db, reportId: string) {
  const rows = await db.select().from(reportAiDrafts).where(eq(reportAiDrafts.reportId, reportId)).orderBy(desc(reportAiDrafts.createdAt));
  return rows.map(draftView);
}

export async function reviewDraft(
  db: Db,
  ctx: RequestContext,
  reportId: string,
  draftId: string,
  review: { action: "accept" } | { action: "reject" } | { action: "edit"; text: string },
) {
  const report = await getReport(db, ctx.actor.countryId, reportId);
  const [draft] = await db.select().from(reportAiDrafts).where(and(eq(reportAiDrafts.id, draftId), eq(reportAiDrafts.reportId, reportId)));
  if (!draft) throw notFound("Draft");
  const status = review.action === "accept" ? "accepted" : review.action === "reject" ? "rejected" : "edited";
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(reportAiDrafts)
      .set({ status, ...(review.action === "edit" ? { text: review.text } : {}), reviewedBy: ctx.actor.id, reviewedAt: new Date() })
      .where(eq(reportAiDrafts.id, draftId))
      .returning();
    await recordAudit(tx, {
      actor: auditActor(ctx.actor),
      countryId: report.countryId,
      projectId: report.projectId,
      action: `ai.draft.${review.action}`,
      entityType: "report_ai_draft",
      entityId: draftId,
      previous: { status: draft.status },
      next: { status, sectionKey: draft.sectionKey },
      ip: ctx.ip,
      requestId: ctx.requestId,
    });
    return draftView(row!);
  });
}

/** Review of the newest draft of a section (key of the layout section, or `ai.KEY` of a template field). */
export async function reviewSectionDraft(
  db: Db,
  ctx: RequestContext,
  reportId: string,
  sectionKey: string,
  review: { action: "accept" } | { action: "reject" } | { action: "edit"; text: string },
) {
  const key = sectionKey.startsWith("ai.") ? sectionKey.slice(3) : sectionKey;
  const [draft] = await db
    .select()
    .from(reportAiDrafts)
    .where(and(eq(reportAiDrafts.reportId, reportId), eq(reportAiDrafts.sectionKey, key)))
    .orderBy(desc(reportAiDrafts.createdAt))
    .limit(1);
  if (!draft) throw notFound("Draft");
  return reviewDraft(db, ctx, reportId, draft.id, review);
}

export async function listPayloadLogs(db: Db, projectId: string, limit = 50) {
  const rows = await db.select().from(aiPayloadLogs).where(eq(aiPayloadLogs.projectId, projectId)).orderBy(desc(aiPayloadLogs.createdAt)).limit(Math.min(limit, 200));
  return rows.map((l) => ({ id: l.id, reportId: l.reportId, requestedBy: l.requestedBy, endpoint: l.endpoint, model: l.model, payload: l.payload, payloadSha256: l.payloadSha256, status: l.status, error: l.error, createdAt: l.createdAt, completedAt: l.completedAt }));
}
