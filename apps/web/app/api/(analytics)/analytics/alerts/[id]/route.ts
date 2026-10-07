import { uuidSchema } from "@mdp/shared";
import { json, requireSession, route } from "@mdp/db/http";
import { getAlert } from "@mdp/analytics";

export const dynamic = "force-dynamic";

/** Alert with its append-only history. */
export const GET = route<{ id: string }>(async ({ req, db, params }) => {
  const session = await requireSession(req, db);
  return json(await getAlert(db, session.user, uuidSchema.parse(params.id)));
});
