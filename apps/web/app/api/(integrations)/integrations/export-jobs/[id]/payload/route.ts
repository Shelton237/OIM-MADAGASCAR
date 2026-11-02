import { json, route } from "@mdp/db/http";
import { requireProject } from "@mdp/db";
import { auditDownload, authed, download, idParam } from "../../../_lib";

export const dynamic = "force-dynamic";
import { getJob } from "@mdp/integrations";

async function loadJob(args: { db: import("@mdp/db").Db; req: Request; requestId: string; params: { id: string } }) {
  const { user, ctx } = await authed(args);
  const job = await getJob(args.db, user.countryId, idParam.parse(args.params.id));
  await requireProject(args.db, user, job.projectId, "export:run");
  return { user, ctx, job };
}

/**
 * The payload as built (secret free), for inspection and as the audit reference. With `?download=1` the same payload
 * is returned as a JSON file (`dataValueSets` for DHIS2), which is how a dry run is handed to the ministry for
 * validation before any instance exists (docs/runbooks/dhis2.md); the download is audited.
 */
export const GET = route<{ id: string }>(async (args) => {
  const { ctx, job } = await loadJob(args);
  const wantsFile = new URL(args.req.url).searchParams.get("download") === "1";
  if (!wantsFile) return json({ jobId: job.id, payloadSha256: job.payloadSha256, rowCount: job.rowCount, payload: job.payload });
  if (job.payload === null || job.payload === undefined) return json({ error: { code: "not_ready", message: "The payload is not built yet" } }, { status: 409 });
  const scope = job.scope as { period?: { label?: string } };
  const label = (scope.period?.label ?? job.id).replace(/[^\w.-]+/g, "_");
  await auditDownload(args.db, ctx, {
    projectId: job.projectId,
    entityType: "export_job",
    entityId: job.id,
    action: "export.payload.download",
    extra: { mode: job.mode, payloadSha256: job.payloadSha256, rowCount: job.rowCount },
  });
  return download(Buffer.from(JSON.stringify(job.payload, null, 2), "utf8"), `export-${job.mode}-${label}.json`, "application/json; charset=utf-8");
});
