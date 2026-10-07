import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Executor } from "./client";

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

/**
 * Fixed-window counter stored in PostgreSQL so every stateless web container shares it (R-NF-12).
 * The bucket key is hashed: no e-mail address or IP is stored in clear.
 */
export async function hitRateLimit(
  db: Executor,
  bucket: string,
  max: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const key = createHash("sha256").update(bucket).digest("hex");
  const res = await db.execute<{ count: number; retry_after: number }>(sql`
    INSERT INTO rate_limits AS r (key, window_start, count)
    VALUES (${key}, now(), 1)
    ON CONFLICT (key) DO UPDATE SET
      window_start = CASE WHEN r.window_start < now() - make_interval(secs => ${windowSeconds}::double precision)
                          THEN now() ELSE r.window_start END,
      count = CASE WHEN r.window_start < now() - make_interval(secs => ${windowSeconds}::double precision)
                   THEN 1 ELSE r.count + 1 END
    RETURNING r.count,
      GREATEST(1, CEIL(EXTRACT(EPOCH FROM (r.window_start + make_interval(secs => ${windowSeconds}::double precision) - now()))))::int AS retry_after
  `);
  const row = res.rows[0];
  const count = Number(row?.count ?? 1);
  return { allowed: count <= max, count, retryAfterSeconds: Number(row?.retry_after ?? windowSeconds) };
}
