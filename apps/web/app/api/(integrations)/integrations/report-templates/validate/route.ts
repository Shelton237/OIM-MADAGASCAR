import { json, route } from "@mdp/db/http";
import { requireProject, ServiceError } from "@mdp/db";
import { toReportLocale } from "@mdp/shared";
import { authed, idParam } from "../../_lib";

export const dynamic = "force-dynamic";
import { buildCatalog, checkPlaceholders, formatFromFileName, inspectTemplate, MAX_TEMPLATE_BYTES } from "@mdp/integrations";

/**
 * Dry run of a template before it is uploaded (report:draft on the project): multipart `file` and `projectId`. Lists
 * the fields found and those the project cannot fill (unknown grammar, unknown indicator, malformed chart). Nothing is
 * stored; malformed placeholders answer 422 `invalid_template` like the upload.
 */
export const POST = route(async (args) => {
  const { user } = await authed(args);
  const declared = Number(args.req.headers.get("content-length") ?? 0);
  if (declared > MAX_TEMPLATE_BYTES + 1024 * 64) throw new ServiceError("validation_failed", "File too large");
  const form = await args.req.formData();
  const projectId = idParam.parse(form.get("projectId"));
  await requireProject(args.db, user, projectId, "report:draft");
  const file = form.get("file");
  if (!(file instanceof File)) throw new ServiceError("validation_failed", "Field \"file\" is required");
  if (file.size === 0 || file.size > MAX_TEMPLATE_BYTES) throw new ServiceError("validation_failed", "File too large");
  const format = formatFromFileName(file.name);
  const placeholders = await inspectTemplate(format, Buffer.from(await file.arrayBuffer()));
  const locale = toReportLocale(form.get("locale"));
  const issues = checkPlaceholders(placeholders, await buildCatalog(args.db, projectId, locale));
  return json({ format, placeholders, issues, ok: issues.length === 0 });
});
