import { createHash } from "node:crypto";
import { mkdir, open, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { Executor } from "./client";

/**
 * Daily copy of the audit log to files outside the database (R-NF-16, ADR-0022): one NDJSON file per UTC day,
 * `audit-YYYY-MM-DD.ndjson`, with a `.sha256` sidecar. A file is written once (temporary name, then renamed) and never
 * rewritten, so a copy taken by the backups proves what the log held that day even if the database were altered.
 * Enabled by AUDIT_EXPORT_DIR (empty = disabled).
 */

const PAGE = 5000;
const DAY_MS = 86_400_000;

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Writes the events of one UTC day; returns the number of events, or null when the file already existed. */
export async function exportAuditDay(db: Executor, dir: string, day: string): Promise<number | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("day must be YYYY-MM-DD");
  const file = join(dir, `audit-${day}.ndjson`);
  if (await exists(file)) return null;
  await mkdir(dir, { recursive: true });
  const tmp = `${file}.partial-${process.pid}`;
  const hash = createHash("sha256");
  const handle = await open(tmp, "w", 0o640);
  let count = 0;
  try {
    let lastId = 0;
    for (;;) {
      const r = await db.execute<Record<string, unknown> & { id: string | number }>(sql`
        SELECT id, occurred_at, country_id, project_id, actor_id, actor_email, action, entity_type, entity_id, previous_value, new_value, ip, request_id
          FROM audit_events
         WHERE occurred_at >= ${`${day}T00:00:00Z`}::timestamptz AND occurred_at < ${`${day}T00:00:00Z`}::timestamptz + interval '1 day'
           AND id > ${lastId}
         ORDER BY id LIMIT ${PAGE}`);
      if (!r.rows.length) break;
      let chunk = "";
      for (const row of r.rows) {
        const line = `${JSON.stringify({ ...row, id: Number(row.id), occurred_at: new Date(row.occurred_at as string | Date).toISOString() })}\n`;
        chunk += line;
        lastId = Number(row.id);
        count++;
      }
      hash.update(chunk);
      await handle.write(chunk);
      if (r.rows.length < PAGE) break;
    }
  } finally {
    await handle.close();
  }
  await rename(tmp, file);
  await writeFile(`${file}.sha256`, `${hash.digest("hex")}  audit-${day}.ndjson\n`, { mode: 0o640 });
  return count;
}

/**
 * Exports the last `days` complete UTC days that have no file yet (yesterday first missing day included), so a worker
 * stopped for a few days catches up. Returns the days written with their event counts.
 */
export async function exportAuditEvents(db: Executor, dir: string, opts: { now?: Date; days?: number } = {}): Promise<{ day: string; events: number }[]> {
  const now = opts.now ?? new Date();
  const out: { day: string; events: number }[] = [];
  for (let i = Math.max(1, opts.days ?? 7); i >= 1; i--) {
    const day = dayOf(new Date(now.getTime() - i * DAY_MS));
    const n = await exportAuditDay(db, dir, day);
    if (n !== null) out.push({ day, events: n });
  }
  return out;
}
