import { desc, eq, inArray } from "drizzle-orm";
import { reportAiDrafts, users, type Db, type ReportRow } from "@mdp/db";
import { REPORT_FORMATS, type ReportFormat } from "@mdp/shared";
import { fail } from "../errors";
import { listLayoutSections, readLayoutOfProject } from "./preview";
import { formatOfFileName, getTemplate, runView, templateView } from "./service";
import type { Placeholder } from "./template";

/**
 * Shapes expected by the Reports screen (apps/web/features/reports/api.ts). They are views of the same data as the
 * canonical endpoints of docs/api/integrations.md; nothing is stored differently.
 */

export type ClientSectionKind = "generated" | "template" | "manual";

export interface ClientPlaceholder {
  key: string;
  title: string;
  kind: ClientSectionKind;
}

/** Computed fields are "generated", fields that wait for a human reviewed narrative are "manual", the rest "template". */
export function clientKind(p: Placeholder): ClientSectionKind {
  if (p.kind === "narrative") return "manual";
  if (p.kind === "value" || p.kind === "loop" || p.kind === "chart") return "generated";
  return "template";
}

/** One entry per field a person cares about (indicator values, loops, narrative); label, unit and raw variants are noise. */
export function clientPlaceholders(placeholders: readonly Placeholder[]): ClientPlaceholder[] {
  return placeholders
    .filter((p) => (p.kind === "value" || p.kind === "loop" || p.kind === "narrative" || p.kind === "chart") && !/\.(label|unit|raw)$/.test(p.name))
    .map((p) => ({ key: p.name, title: p.name, kind: clientKind(p) }));
}

/** With a layout (project configuration) the template exposes its narrative sections; otherwise its fields. */
export async function clientTemplateView(db: Db, projectId: string, t: ReturnType<typeof templateView>) {
  const layout = await readLayoutOfProject(db, projectId);
  const sections = layout ? layout.sections.map((s) => ({ key: s.key, title: s.title, kind: s.state })) : clientPlaceholders(t.placeholders as Placeholder[]);
  return { ...t, placeholders: sections, sections };
}

type RunView = ReturnType<typeof runView>;

export async function authorNames(db: Db, ids: (string | null)[]): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!list.length) return new Map();
  const rows = await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, list));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export function clientRunView(run: RunView, templateName: string | null, authors: Map<string, string>) {
  const parameters = (run.parameters ?? {}) as Record<string, unknown>;
  const format = formatOfFileName(run.fileName);
  return {
    id: run.id,
    reportId: run.reportId,
    versionNo: run.versionNo,
    status: run.status,
    createdAt: run.createdAt,
    author: run.requestedBy ? (authors.get(run.requestedBy) ?? null) : null,
    parameters: { ...parameters, ...(templateName ? { templateName } : {}) },
    provisionalShare: null as number | null,
    dataState: run.dataState,
    files: [
      ...(run.status === "succeeded" && run.fileName ? [{ format, name: run.fileName }] : []),
      ...(run.status === "succeeded" && run.pdfFileName ? [{ format: "pdf" as const, name: run.pdfFileName }] : []),
    ] as { format: FileFormat; name: string }[],
    pdfRequested: run.pdfRequested,
    deliveryId: run.deliveryId,
    error: run.error,
  };
}

/** A file of a version: one of the office formats, or its PDF copy. */
export type FileFormat = ReportFormat | "pdf";

export function requireFormat(value: string | null): FileFormat | null {
  if (value === null || value === "") return null;
  if (value === "pdf" || (REPORT_FORMATS as readonly string[]).includes(value)) return value as FileFormat;
  throw fail("unsupported_format", "validation_failed", "format must be docx, xlsx, pptx or pdf");
}

/** Sections of a report for the screen: the fields of its template, with the review state of any AI draft. */
export async function clientSections(db: Db, report: ReportRow) {
  const laid = await listLayoutSections(db, report);
  if (laid) return laid.map((s) => ({ ...s, id: s.key, placeholder: s.key }));
  const tpl = await getTemplate(db, report.countryId, report.templateId);
  const drafts = await db.select().from(reportAiDrafts).where(eq(reportAiDrafts.reportId, report.id)).orderBy(desc(reportAiDrafts.createdAt));
  const status = new Map<string, "pending" | "accepted" | "edited" | "rejected">();
  for (const d of drafts) if (!status.has(d.sectionKey)) status.set(d.sectionKey, d.status as "pending" | "accepted" | "edited" | "rejected");
  return clientPlaceholders(tpl.placeholders as Placeholder[]).map((p) => ({
    id: p.key,
    key: p.key,
    title: p.title,
    kind: p.kind,
    placeholder: p.key,
    hasData: true,
    aiDraftStatus: p.key.startsWith("ai.") ? (status.get(p.key.slice(3)) ?? null) : null,
  }));
}
