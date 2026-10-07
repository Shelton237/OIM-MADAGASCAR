import { json, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam, download, auditDownload } from "../../../../../_lib";

export const dynamic = "force-dynamic";
import { getReport, getRun, MIME } from "@mdp/integrations";


export const GET = route<{ id: string; versionId: string }>(async (args) => {
  const { user, ctx } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "data:read");
  const run = await getRun(args.db, report.id, idParam.parse(args.params.versionId));
  if (run.status !== "succeeded" || !run.file) return json({ error: { code: "not_ready", message: "This version has no file yet" } }, { status: 409 });
  await auditDownload(args.db, ctx, { projectId: report.projectId, entityType: "report_run", entityId: run.id, action: "report.download", extra: { fileSha256: run.fileSha256 } });
  const format = (run.fileName ?? "").endsWith(".xlsx") ? "xlsx" : "docx";
  return download(run.file, run.fileName ?? "report", MIME[format]);
});
