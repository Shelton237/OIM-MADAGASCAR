import { json, parseBody, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam } from "../../../../_lib";

export const dynamic = "force-dynamic";
import { getReport, reviewDraft } from "@mdp/integrations";
import { aiDraftReviewSchema } from "@mdp/shared";


/** Human review of an AI draft: accept, reject or edit. Nothing enters a file before this. */
export const PATCH = route<{ id: string; draftId: string }>(async (args) => {
  const { user, ctx } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "report:draft");
  const body = await parseBody(args.req, aiDraftReviewSchema);
  return json(await reviewDraft(args.db, ctx, report.id, idParam.parse(args.params.draftId), body));
});
