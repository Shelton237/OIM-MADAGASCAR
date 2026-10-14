import { parseQuery, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { z } from "zod";
import { authed, download, idParam } from "../../_lib";

export const dynamic = "force-dynamic";
import { buildCatalog, MIME, sampleTemplateDocx } from "@mdp/integrations";

/** "Télécharger un modèle d'exemple": a .docx holding every field of the project, to trim and format in Word. */
export const GET = route(async (args) => {
  const { user } = await authed(args);
  const q = parseQuery(args.req, z.object({ projectId: idParam, locale: z.enum(["fr", "en"]).default("fr") }));
  const project = await requireProject(args.db, user, q.projectId, "project:read");
  const catalog = await buildCatalog(args.db, q.projectId, q.locale);
  const name = `${q.locale === "fr" ? "modele-exemple" : "sample-template"}-${project.code}.docx`;
  return download(sampleTemplateDocx(catalog), name, MIME.docx);
});
