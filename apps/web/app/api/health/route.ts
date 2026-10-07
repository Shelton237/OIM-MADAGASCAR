import { sql } from "drizzle-orm";
import { getDb } from "@mdp/db";

export const dynamic = "force-dynamic";

/** Liveness and readiness probe (R-NF-23). Public, returns no sensitive information. */
export async function GET(): Promise<Response> {
  let dbOk = false;
  try {
    await Promise.race([
      getDb().execute(sql`SELECT 1`),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 2000)),
    ]);
    dbOk = true;
  } catch {
    dbOk = false;
  }
  return Response.json(
    { status: dbOk ? "ok" : "degraded", checks: { database: dbOk ? "up" : "down" }, time: new Date().toISOString() },
    { status: dbOk ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
}
