import { uuidSchema } from "@mdp/shared";
import { json, route } from "@mdp/db/http";
import { mapDetail, todayInZone } from "@mdp/analytics";
import { parseWithIndicator } from "../../../_lib/ctx";

export const dynamic = "force-dynamic";

/** Side panel of a monitoring site (R-MP-5). */
export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const { c, ind, f, q } = await parseWithIndicator(req, db);
  return json(await mapDetail(c, ind, { kind: "site", id: uuidSchema.parse(params.id) }, f, q.day ?? q.to ?? todayInZone(), q.step ?? "day"));
});
