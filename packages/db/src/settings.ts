import { and, eq } from "drizzle-orm";
import { authPolicySchema, DEFAULT_AUTH_POLICY, DEFAULT_DISCLAIMER, type AuthPolicy } from "@mdp/shared";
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

const DISCLAIMER_KEY = "disclaimer.text";
export type DisclaimerText = { fr: string; en: string };

/** Disclaimer per locale, stored per country; missing or empty values use the default wording (R-VW-1). */
export async function getDisclaimer(db: Executor, countryId: string): Promise<DisclaimerText> {
  const [row] = await db
    .select()
    .from(settings)
    .where(and(eq(settings.countryId, countryId), eq(settings.key, DISCLAIMER_KEY)));
  const v = (row?.value ?? {}) as { fr?: unknown; en?: unknown };
  const pick = (x: unknown, d: string) => (typeof x === "string" && x.trim() ? x : d);
  return { fr: pick(v.fr, DEFAULT_DISCLAIMER.fr), en: pick(v.en, DEFAULT_DISCLAIMER.en) };
}

/** Updates the given locales only; an empty string restores the default wording. Audited. */
export async function updateDisclaimer(
  db: Db,
  countryId: string,
  patch: { fr?: string; en?: string },
  actor: AuditActor,
  ctx: { ip?: string | null; requestId?: string | null } = {},
): Promise<DisclaimerText> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(settings)
      .where(and(eq(settings.countryId, countryId), eq(settings.key, DISCLAIMER_KEY)));
    const stored = { ...((row?.value ?? {}) as Record<string, string>) };
    for (const l of ["fr", "en"] as const) if (patch[l] !== undefined) stored[l] = patch[l] as string;
    await tx
      .insert(settings)
      .values({ countryId, key: DISCLAIMER_KEY, value: stored, updatedBy: actor.id })
      .onConflictDoUpdate({ target: [settings.countryId, settings.key], set: { value: stored, updatedBy: actor.id, updatedAt: new Date() } });
    const previous = row ? (row.value as unknown) : null;
    await recordAudit(tx, { actor, countryId, action: "settings.disclaimer.update", entityType: "settings", entityId: DISCLAIMER_KEY, previous, next: stored, ...ctx });
    return getDisclaimer(tx, countryId);
  });
}
