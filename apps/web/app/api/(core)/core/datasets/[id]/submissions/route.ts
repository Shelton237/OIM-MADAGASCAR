import { attachSubmissionsInputSchema, uuidSchema } from "@mdp/shared";
import { attachSubmissions } from "@mdp/db";
import { contextFor, json, parseBody, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/** Links submissions to the dataset (dataset:manage). */
export const POST = route<{ id: string }>(async ({ req, db, params, requestId }) => {
  const session = await requireSession(req, db);
  const input = await parseBody(req, attachSubmissionsInputSchema);
  return json(await attachSubmissions(db, contextFor(session, req, requestId), uuidSchema.parse(params.id), input.submissionIds), { status: 201 });
});
