import { json, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { authed, idParam, download, auditDownload } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getJob } from "@mdp/integrations";

async function loadJob(args: { db: import("@mdp/db").Db; req: Request; requestId: string; params: { id: string } }) {
  const { user, ctx } = await authed(args);
  const job = await getJob(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, job.projectId, "export:run");
  return { user, ctx, job };
}

export const GET = route<{ id: string }>(async (args) => {
  const { ctx, job } = await loadJob(args);
  if (!job.artifact || !job.artifactName) return json({ error: { code: "not_found", message: "No file for this job" } }, { status: 404 });
  await auditDownload(args.db, ctx, { projectId: job.projectId, entityType: "export_job", entityId: job.id, action: "export.artifact.download" });
  return download(job.artifact, job.artifactName, job.artifactType ?? "application/octet-stream");
});
