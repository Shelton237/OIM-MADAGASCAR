import { json, parseBody, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getReport, previewSection, requestDrafts } from "@mdp/integrations";
import { aiDraftRequestSchema } from "@mdp/shared";


export const POST = route<{ id: string }>(async (args) => {
  const { user, ctx } = await authed(args);
  const report = await getReport(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, report.projectId, "report:draft");
  const body = await parseBody(args.req, aiDraftRequestSchema);
  const result = await requestDrafts(args.db, ctx, report.id, { sections: body.sections });
  // `items`: the previews of the drafted sections (Reports screen); `drafts` stays the canonical list.
  const keys = [...new Set(result.drafts.map((d) => d.sectionKey))];
  const items = [];
  for (const k of keys) items.push(await previewSection(args.db, report, k).catch(() => null));
  return json({ ...result, items: items.filter((x) => x !== null) }, { status: 201 });
});
