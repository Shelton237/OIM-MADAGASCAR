import { json, route } from "@mdp/db/http";
import { recordAudit, reports } from "@mdp/db";
import { getRunById, MIME, PDF_MIME, verifyReportLink, type LinkFormat } from "@mdp/integrations";
import { eq } from "drizzle-orm";
import { download, idParam } from "../../../_lib";

export const dynamic = "force-dynamic";

/**
 * Signed, expiring download link of a distribution e-mail whose files were too large to be attached
 * (docs/api/integrations.md "Scheduled reports and distribution"). No session: the HMAC signature (SECRET_KEY) over the
 * version id, the format and the expiry is the authorisation. Every download is audited; an invalid or expired link
 * answers 404 / 410 without saying whether the version exists.
 */
export const GET = route<{ runId: string; format: string }>(async (args) => {
  const parsedId = idParam.safeParse(args.params.runId);
  const q = new URL(args.req.url).searchParams;
  const check = parsedId.success ? verifyReportLink({ runId: parsedId.data, format: args.params.format, exp: q.get("exp"), sig: q.get("sig") }) : ({ ok: false, reason: "invalid" } as const);
  if (!check.ok) {
    return check.reason === "expired"
      ? json({ error: { code: "link_expired", message: "This download link has expired" } }, { status: 410 })
      : json({ error: { code: "not_found", message: "Unknown download link" } }, { status: 404 });
  }
  const run = await getRunById(args.db, parsedId.data as string).catch(() => null);
  const format = args.params.format as LinkFormat;
  const file = format === "pdf" ? run?.pdfFile : run?.file;
  const name = format === "pdf" ? run?.pdfFileName : run?.fileName;
  const matches = format === "pdf" || (run?.fileName ?? "").toLowerCase().endsWith(`.${format}`);
  if (!run || run.status !== "succeeded" || !file || !name || !matches) return json({ error: { code: "not_found", message: "Unknown download link" } }, { status: 404 });
  const [report] = await args.db.select({ countryId: reports.countryId, projectId: reports.projectId }).from(reports).where(eq(reports.id, run.reportId));
  await recordAudit(args.db, {
    actor: null,
    countryId: report?.countryId ?? null,
    projectId: report?.projectId ?? null,
    action: "report.download.link",
    entityType: "report_run",
    entityId: run.id,
    next: { format, deliveryId: run.deliveryId, sha256: format === "pdf" ? run.pdfSha256 : run.fileSha256 },
    ip: args.req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
    requestId: args.requestId,
  });
  return download(file, name, format === "pdf" ? PDF_MIME : MIME[format]);
});
