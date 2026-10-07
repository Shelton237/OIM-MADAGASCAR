import { requireSession, route } from "@mdp/db/http";
import { verifyMfa } from "@mdp/db";

export const dynamic = "force-dynamic";

/** Placeholder: MFA is designed for (schema, session gate) but not implemented (R-AC-4). Always answers 501. */
export const POST = route(async ({ req, db }) => {
  await requireSession(req, db, { allowMfaPending: true, allowPasswordChangePending: true });
  return verifyMfa();
});
