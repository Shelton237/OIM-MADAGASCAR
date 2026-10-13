import { contextFor, parseQuery, requireSession, route } from "@mdp/db/http";
import { contractQuerySchema, runExport } from "@mdp/analytics";
import { withUiLocale } from "../../_lib/ctx";

export const dynamic = "force-dynamic";

/** CSV or XLSX of a widget or of the rows behind it (R-DB-5). Needs export:run; audited. */
export const GET = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const q = withUiLocale(req, parseQuery(req, contractQuerySchema));
  const file = await runExport(db, contextFor(session, req, requestId), q);
  const body = typeof file.body === "string" ? file.body : new Uint8Array(file.body);
  return new Response(body, {
    headers: { "content-type": file.contentType, "content-disposition": `attachment; filename="${file.filename}"`, "cache-control": "no-store" },
  });
});
