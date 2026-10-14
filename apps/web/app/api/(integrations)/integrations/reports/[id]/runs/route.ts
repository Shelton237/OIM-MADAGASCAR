import { json, parseOptionalBody, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam } from "../../../_lib";

export const dynamic = "force-dynamic";
import { authorNames, clientRunView, getReport, getTemplate, listRuns, requestRun } from "@mdp/integrations";
import { generateRunInputSchema } from "@mdp/shared";
import { z } from "zod";

/** `pdf`: also produce a PDF copy (needs the conversion service, 409 `pdf_unavailable` otherwise). */
const runInputSchema = generateRunInputSchema.extend({ pdf: z.boolean().default(false) });

type P = { id: string };

/** Same data as GET .../versions, in the shape used by the Reports screen (files, author, template name). */
export const GET = route<P>(async (args) => {
  const { user } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "project:read");
  const [runs, template] = await Promise.all([listRuns(args.db, report.id), getTemplate(args.db, user.countryId, report.templateId)]);
  const authors = await authorNames(args.db, runs.map((r) => r.requestedBy));
  return json({ items: runs.map((r) => clientRunView(r, template.name, authors)) });
});

/** Queues a new version (202), like POST .../versions. The worker generates the file; poll GET .../runs. */
export const POST = route<P>(async (args) => {
  const { user, ctx } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "report:draft");
  const body = await parseOptionalBody(args.req, runInputSchema);
  const run = await requestRun(args.db, ctx, report.id, body);
  const [template, authors] = await Promise.all([getTemplate(args.db, user.countryId, report.templateId), authorNames(args.db, [run.requestedBy])]);
  return json(clientRunView(run, template.name, authors), { status: 202 });
});
