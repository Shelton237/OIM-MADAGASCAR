import { json, route } from "@mdp/db/http";
import { mapDetail, todayInZone } from "@mdp/analytics";
import { parseWithIndicator } from "../../../_lib/ctx";

export const dynamic = "force-dynamic";

/** Side panel of an administrative unit, addressed by its code (R-MP-5). */
export const GET = route<{ code: string }>(async ({ req, db, params }) => {
  const { c, ind, f, q } = await parseWithIndicator(req, db);
  return json(await mapDetail(c, ind, { kind: "unit", code: decodeURIComponent(params.code), level: q.level }, f, q.day ?? q.to ?? todayInZone(), q.step ?? "day"));
});
