import { parseQuery, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { z } from "zod";
import { authed, download, idParam } from "../../_lib";

export const dynamic = "force-dynamic";
import { buildCatalog, MIME, readChartStyle, sampleTemplateDocx, sampleTemplatePptx } from "@mdp/integrations";

/**
 * "Télécharger un modèle d'exemple": a .docx (default) or a .pptx (`format=pptx`, A4 portrait deck coloured with the
 * project palette) holding every field of the project, to trim and format in Word or PowerPoint.
 */
export const GET = route(async (args) => {
  const { user } = await authed(args);
  const q = parseQuery(args.req, z.object({ projectId: idParam, locale: z.enum(["fr", "en"]).default("fr"), format: z.enum(["docx", "pptx"]).default("docx") }));
  const project = await requireProject(args.db, user, q.projectId, "project:read");
  const catalog = await buildCatalog(args.db, q.projectId, q.locale);
  const name = `${q.locale === "fr" ? "modele-exemple" : "sample-template"}-${project.code}.${q.format}`;
  if (q.format === "pptx") {
    const style = readChartStyle(project.settings);
    return download(sampleTemplatePptx(catalog, { accent: style.palette[0] as string, text: style.text }), name, MIME.pptx);
  }
  return download(sampleTemplateDocx(catalog), name, MIME.docx);
});
