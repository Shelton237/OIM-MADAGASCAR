import { auditQuerySchema } from "@mdp/shared";
import { auditToCsv, countAudit, listAudit, recordAudit, requireProject } from "@mdp/db";
import { clientIp, json, parseQuery, requirePermission, requireSession, route } from "@mdp/db/http";

export const dynamic = "force-dynamic";

/**
 * Read-only audit log (R-AC-3, R-NF-16). Only GET is exported: there is deliberately no way to
 * modify or delete an event through the API. `format=csv` exports the filtered events.
 */
export const GET = route(async ({ req, db, requestId }) => {
  const session = await requireSession(req, db);
  const { format, ...filter } = parseQuery(req, auditQuerySchema);
  if (filter.projectId) await requireProject(db, session.user, filter.projectId, "audit:read");
  else requirePermission(session.user, "audit:read_all");

  const rows = await listAudit(db, filter);
  if (format === "csv") {
    await recordAudit(db, {
      actor: { id: session.user.id, email: session.user.email },
      countryId: session.user.countryId,
      projectId: filter.projectId ?? null,
      action: "audit.export",
      entityType: "audit_log",
      next: { format, filter, rows: rows.length },
      ip: clientIp(req),
      requestId,
    });
    return new Response(auditToCsv(rows), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="audit-log.csv"',
        "cache-control": "no-store",
      },
    });
  }
  return json({ items: rows, total: await countAudit(db, filter) });
});
