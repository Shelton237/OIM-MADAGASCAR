import { sql } from "drizzle-orm";
import type { Executor } from "@mdp/db";

/**
 * Short-lived store of raw webhook bodies (migration 0078, ADR-0022). The pg-boss job carries only the row id; the row
 * is deleted as soon as the submission is processed (or abandoned), and by the daily retention purge after
 * `expires_at` at the latest. Nothing here is ever logged.
 */

export const INBOX_TTL_DAYS = 7;

export async function putInbox(db: Executor, row: { countryId: string; koboUuid: string; payload: Record<string, unknown> }): Promise<string> {
  const r = await db.execute<{ id: string }>(sql`
    INSERT INTO ingestion_inbox (country_id, kobo_uuid, payload, expires_at)
    VALUES (${row.countryId}::uuid, ${row.koboUuid}::uuid, ${JSON.stringify(row.payload)}::jsonb, now() + make_interval(days => ${INBOX_TTL_DAYS}::int))
    RETURNING id`);
  return r.rows[0]!.id;
}

/** The waiting body, or null when it was already processed, purged or erased. */
export async function readInbox(db: Executor, id: string): Promise<Record<string, unknown> | null> {
  const r = await db.execute<{ payload: Record<string, unknown> }>(sql`SELECT payload FROM ingestion_inbox WHERE id = ${id}::uuid`);
  return r.rows[0]?.payload ?? null;
}

export async function dropInbox(db: Executor, id: string): Promise<void> {
  await db.execute(sql`DELETE FROM ingestion_inbox WHERE id = ${id}::uuid`);
}
