import { json, parseQuery, readBodyLimited, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { z } from "zod";
import { authed, idParam, requireAdminAction } from "../_lib";

export const dynamic = "force-dynamic";
import { checkPlaceholders, clientTemplateView, listTemplates, uploadTemplate, type Placeholder } from "@mdp/integrations";
import { ServiceError } from "@mdp/db";


const MAX = 10 * 1024 * 1024;

/** Active templates for the project's users; administrators see all versions, including inactive ones. */
export const GET = route(async (args) => {
  const { user, ctx } = await authed(args);
  const q = parseQuery(args.req, z.object({ projectId: idParam.optional(), includeInactive: z.enum(["true", "false"]).optional() }));
  if (q.projectId) await requireProject(args.db, user, q.projectId, "report:draft");
  else requireAdminAction(user, "settings:manage");
  const all = q.projectId ? await listTemplates(args.db, user.countryId, { activeOnly: true }) : await listTemplates(args.db, user.countryId, { activeOnly: q.includeInactive !== "true" });
  void ctx;
  // With projectId (the Reports screen) fields come as { key, title, kind }; the administrator list keeps { name, kind }.
  return json({ items: q.projectId ? await Promise.all(all.map((t) => clientTemplateView(args.db, q.projectId as string, t))) : all });
});

/** multipart/form-data: file (docx, xlsx or pptx), name (optional, defaults to the file name). Administrator only. */
export const POST = route(async (args) => {
  const { user, ctx } = await authed(args);
  requireAdminAction(user, "settings:manage");
  // The body is read with a byte cap before multipart parsing: a missing or false Content-Length cannot make the
  // server buffer more than the limit (plus room for the multipart envelope and the name field).
  const form = await (await readBodyLimited(args.req, MAX + 1024 * 64)).formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw new ServiceError("validation_failed", "Field \"file\" is required");
  if (file.size > MAX) throw new ServiceError("validation_failed", "File too large");
  const name = z.string().trim().min(1).max(200).parse(form.get("name") || file.name.replace(/\.[^.]+$/, ""));
  const created = await uploadTemplate(args.db, ctx, { name, fileName: file.name, content: Buffer.from(await file.arrayBuffer()) });
  // Static check of the fields (grammar, charts); the check against a project's indicators is POST /report-templates/validate.
  return json({ ...created, issues: checkPlaceholders(created.placeholders as Placeholder[], null) }, { status: 201 });
});
