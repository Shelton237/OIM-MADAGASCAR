import { json, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam, download, auditDownload } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getReport, getRunById, MIME, PDF_MIME, requireFormat } from "@mdp/integrations";

/** Download link of the Reports screen: the version id alone (and an optional `format` that must match the file). */
export const GET = route<{ id: string }>(async (args) => {
  const { user, ctx } = await authed(args);
  const run = await getRunById(args.db, idParam.parse(args.params.id));
  const report = await getReport(args.db, user.countryId, run.reportId);
  await requireProject(args.db, user, report.projectId, "data:read");
  if (run.status !== "succeeded" || !run.file) return json({ error: { code: "not_ready", message: "This version has no file yet" } }, { status: 409 });
  const format = (run.fileName ?? "").endsWith(".xlsx") ? "xlsx" : "docx";
  const wanted = requireFormat(new URL(args.req.url).searchParams.get("format"));
  if (wanted === "pdf") {
    // PDF copy produced by the conversion service (optional, ADR-0021).
    if (!run.pdfFile) return json({ error: { code: "not_found", message: "This version has no PDF copy" } }, { status: 404 });
    await auditDownload(args.db, ctx, { projectId: report.projectId, entityType: "report_run", entityId: run.id, action: "report.download", extra: { format: "pdf", pdfSha256: run.pdfSha256 } });
    return download(run.pdfFile, run.pdfFileName ?? "report.pdf", PDF_MIME);
  }
  if (wanted && wanted !== format) return json({ error: { code: "not_found", message: "This version has no file in that format" } }, { status: 404 });
  await auditDownload(args.db, ctx, { projectId: report.projectId, entityType: "report_run", entityId: run.id, action: "report.download", extra: { fileSha256: run.fileSha256 } });
  return download(run.file, run.fileName ?? "report", MIME[format]);
});
