import { and, eq } from "drizzle-orm";
import { authPolicySchema, DEFAULT_AUTH_POLICY, type AuthPolicy } from "@mdp/shared";
import { recordAudit, type AuditActor } from "./audit";
import type { Db, Executor } from "./client";
import { settings } from "./schema";

const AUTH_POLICY_KEY = "auth.policy";

export async function getAuthPolicy(db: Executor, countryId: string): Promise<AuthPolicy> {
  const [row] = await db
    .select()
    .from(settings)
    .where(and(eq(settings.countryId, countryId), eq(settings.key, AUTH_POLICY_KEY)));
  if (!row) return DEFAULT_AUTH_POLICY;
  const parsed = authPolicySchema.safeParse(row.value);
  return parsed.success ? parsed.data : DEFAULT_AUTH_POLICY;
}

export async function updateAuthPolicy(
  db: Db,
  countryId: string,
  patch: Partial<AuthPolicy>,
  actor: AuditActor,
  ctx: { ip?: string | null; requestId?: string | null } = {},
): Promise<AuthPolicy> {
  return db.transaction(async (tx) => {
    const previous = await getAuthPolicy(tx, countryId);
    const next = authPolicySchema.parse({ ...previous, ...patch });
    await tx
      .insert(settings)
      .values({ countryId, key: AUTH_POLICY_KEY, value: next, updatedBy: actor.id })
      .onConflictDoUpdate({
        target: [settings.countryId, settings.key],
        set: { value: next, updatedBy: actor.id, updatedAt: new Date() },
      });
    await recordAudit(tx, {
      actor,
      countryId,
      action: "settings.auth_policy.update",
      entityType: "settings",
      entityId: AUTH_POLICY_KEY,
      previous,
      next,
      ...ctx,
    });
    return next;
  });
}
