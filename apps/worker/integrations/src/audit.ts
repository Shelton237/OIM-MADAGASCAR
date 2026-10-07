import { eq } from "drizzle-orm";
import { users, type Executor, type AuditActor } from "@mdp/db";

/** Audit actor for work done by the worker on behalf of a user. */
export async function actorById(db: Executor, id: string | null): Promise<AuditActor | null> {
  if (!id) return null;
  const [u] = await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, id));
  return u ?? null;
}
