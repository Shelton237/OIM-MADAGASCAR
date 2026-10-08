import { registerAnalyticsProviders } from "@mdp/analytics/providers";
import { hasRegisteredProviders } from "@mdp/integrations";
import { recordAudit, ServiceError, type Db, type RequestContext } from "@mdp/db";
import { contextFor, requirePermission, requireSession, type RouteArgs } from "@mdp/db/http";
import { z } from "zod";

/** Shared by the route handlers of the integrations area. */

export const idParam = z.uuid();

/**
 * The data providers (indicator aggregates, exportable batches) are registered by the worker at start-up. The web
 * process serves the AI payload preview and export checks, which read them too: register them on first use here, in the
 * same module graph as the route handlers (an instrumentation hook would not share the registry). A provider already
 * registered (tests) is left alone.
 */
export function ensureProviders(db: Db): void {
  if (!hasRegisteredProviders()) registerAnalyticsProviders(db);
}

export async function authed(args: Pick<RouteArgs<unknown>, "req" | "db" | "requestId">) {
  ensureProviders(args.db);
  const session = await requireSession(args.req, args.db);
  const ctx: RequestContext = contextFor(session, args.req, args.requestId);
  return { user: session.user, ctx };
}

/** Platform-wide administration of connectors, templates, AI provider. */
export function requireAdminAction(user: RequestContext["actor"], action: "connector:manage" | "settings:manage") {
  requirePermission(user, action);
}

export function download(data: Buffer, fileName: string, contentType: string): Response {
  const safe = fileName.replace(/[^\w.-]+/g, "_");
  return new Response(new Uint8Array(data), {
    headers: {
      "content-type": contentType,
      "content-disposition": `attachment; filename="${safe}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function auditDownload(db: Db, ctx: RequestContext, p: { projectId: string; entityType: string; entityId: string; action: string; extra?: Record<string, unknown> }) {
  await recordAudit(db, {
    actor: { id: ctx.actor.id, email: ctx.actor.email },
    countryId: ctx.actor.countryId,
    projectId: p.projectId,
    action: p.action,
    entityType: p.entityType,
    entityId: p.entityId,
    next: p.extra ?? null,
    ip: ctx.ip,
    requestId: ctx.requestId,
  });
}

export function limitOf(req: Request, max = 200, def = 50): { limit: number; offset: number } {
  const q = new URL(req.url).searchParams;
  return { limit: Math.min(Math.max(Number(q.get("limit") ?? def) || def, 1), max), offset: Math.max(Number(q.get("offset") ?? 0) || 0, 0) };
}

export { ServiceError };
