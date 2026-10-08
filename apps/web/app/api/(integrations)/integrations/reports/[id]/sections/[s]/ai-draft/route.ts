import { json, parseBody, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { z } from "zod";
import { authed, idParam } from "../../../../../_lib";

export const dynamic = "force-dynamic";
import { getReport, previewSection, reviewSectionDraft } from "@mdp/integrations";
import { aiDraftReviewSchema } from "@mdp/shared";

/** Human review (accept, reject, edit) of the newest AI draft of a section; answers with the updated preview. */
export const PATCH = route<{ id: string; s: string }>(async (args) => {
  const { user, ctx } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "report:draft");
  const section = z.string().min(1).max(100).parse(args.params.s);
  const body = await parseBody(args.req, aiDraftReviewSchema);
  await reviewSectionDraft(args.db, ctx, report.id, section, body);
  return json(await previewSection(args.db, report, section));
});
