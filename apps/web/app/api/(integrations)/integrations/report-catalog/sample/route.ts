import { parseQuery, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { reportLocaleSchema } from "@mdp/shared";
import { z } from "zod";
import { authed, download, idParam } from "../../_lib";

export const dynamic = "force-dynamic";
import { buildCatalog, MIME, readChartStyle, sampleTemplateDocx, sampleTemplatePptx } from "@mdp/integrations";

/** File name of the sample, in the language of the catalogue ("modely ohatra": sample template in Malagasy). */
const SAMPLE_FILE_NAME = { fr: "modele-exemple", en: "sample-template", mg: "modely-ohatra" } as const;

/**
 * "Télécharger un modèle d'exemple": a .docx (default) or a .pptx (`format=pptx`, A4 portrait deck coloured with the
 * project palette) holding every field of the project, to trim and format in Word or PowerPoint.
 */
export const GET = route(async (args) => {
  const { user } = await authed(args);
  const q = parseQuery(args.req, z.object({ projectId: idParam, locale: reportLocaleSchema.default("fr"), format: z.enum(["docx", "pptx"]).default("docx") }));
  const project = await requireProject(args.db, user, q.projectId, "project:read");
  const catalog = await buildCatalog(args.db, q.projectId, q.locale);
  const name = `${SAMPLE_FILE_NAME[q.locale]}-${project.code}.${q.format}`;
  if (q.format === "pptx") {
    const style = readChartStyle(project.settings);
    return download(sampleTemplatePptx(catalog, { accent: style.palette[0] as string, text: style.text }), name, MIME.pptx);
  }
  return download(sampleTemplateDocx(catalog), name, MIME.docx);
});
