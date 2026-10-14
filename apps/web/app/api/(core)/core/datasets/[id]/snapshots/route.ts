import { listSnapshotsQuerySchema, uuidSchema } from "@mdp/shared";
import { listDatasetSnapshots } from "@mdp/db";
import { json, parseQuery, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Frozen compositions of the dataset (ADR-0019), newest first; `withIds=true` adds the submission ids. */
export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const session = await requireSession(req, db);
  const q = parseQuery(req, listSnapshotsQuerySchema);
  return json({ items: await listDatasetSnapshots(db, session.user, uuidSchema.parse(params.id), { withIds: q.withIds ?? false }) });
});
