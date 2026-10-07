import { sql } from "drizzle-orm";
import { ingestionLogs, type Executor } from "@mdp/db";
import type { IngestionAlertJob } from "@mdp/shared";
import { truncate } from "./text";

/**
 * Failure journal and alerting (R-KB-6). Failures are logged (visible in the administration console) and, after the
 * configured number of consecutive failures, one alert per streak is requested through the notification queue.
 * A success resets the streak and re-arms the alert.
 */

export type LogSource = "webhook" | "catchup" | "schema_sync" | "discovery" | "reprocess" | "manual" | "connector";
export type LogResult = "success" | "duplicate" | "failure" | "quarantined" | "ignored" | "alert";

export interface LogEntry {
  countryId: string;
  formId?: string | null;
  koboUuid?: string | null;
  source: LogSource;
  result: LogResult;
  error?: string | null;
  errorCode?: string | null;
  retryCount?: number;
  details?: unknown;
}

export async function logIngestion(db: Executor, e: LogEntry): Promise<void> {
  await db.insert(ingestionLogs).values({
    countryId: e.countryId,
    formId: e.formId ?? null,
    koboUuid: e.koboUuid ?? null,
    source: e.source,
    result: e.result,
    error: e.error ? truncate(e.error, 2000) : null,
    errorCode: e.errorCode ?? null,
    retryCount: e.retryCount ?? 0,
    details: e.details ?? null,
  });
}

/** Delivers an alert to the notification worker (queue `notifications.email`). */
export type AlertSink = (alert: IngestionAlertJob) => Promise<void>;

async function alertRecipients(db: Executor, countryId: string): Promise<{ threshold: number; to: string[] }> {
  const c = await db.execute<{ alert_after_failures: number; alert_recipients: string[] }>(
    sql`SELECT alert_after_failures, alert_recipients FROM kobo_connectors WHERE country_id = ${countryId}`,
  );
  const threshold = c.rows[0]?.alert_after_failures ?? 3;
  let to = c.rows[0]?.alert_recipients ?? [];
  if (!to.length) {
    const admins = await db.execute<{ email: string }>(sql`
      SELECT DISTINCT u.email FROM users u JOIN memberships m ON m.user_id = u.id
      WHERE m.role = 'administrator' AND m.project_id IS NULL AND u.status = 'active' AND u.country_id = ${countryId}`);
    to = admins.rows.map((r) => r.email);
  }
  return { threshold, to };
}

export interface FailureInput {
  countryId: string;
  /** Form-level streak when set, connector-level (KoBo unreachable, token refused) otherwise. */
  formId?: string | null;
  error: string;
}

/** Counts a failure; raises at most one alert per streak. Returns the streak length. */
export async function recordFailure(db: Executor, alert: AlertSink, input: FailureInput): Promise<number> {
  const error = truncate(input.error, 1000);
  let count: number;
  let name: string | null = null;
  if (input.formId) {
    const r = await db.execute<{ consecutive_failures: number; name: string }>(
      sql`UPDATE forms SET consecutive_failures = consecutive_failures + 1, last_error = ${error}, updated_at = now()
          WHERE id = ${input.formId} RETURNING consecutive_failures, name`,
    );
    count = Number(r.rows[0]?.consecutive_failures ?? 1);
    name = r.rows[0]?.name ?? null;
  } else {
    const r = await db.execute<{ consecutive_failures: number }>(
      sql`INSERT INTO kobo_connectors (country_id, consecutive_failures, last_error) VALUES (${input.countryId}, 1, ${error})
          ON CONFLICT (country_id) DO UPDATE SET consecutive_failures = kobo_connectors.consecutive_failures + 1, last_error = ${error}
          RETURNING consecutive_failures`,
    );
    count = Number(r.rows[0]?.consecutive_failures ?? 1);
  }
  const { threshold, to } = await alertRecipients(db, input.countryId);
  if (count < threshold) return count;

  // Atomic claim: only the caller that flips alerted_at from NULL sends the alert.
  const claim = input.formId
    ? await db.execute(sql`UPDATE forms SET alerted_at = now() WHERE id = ${input.formId} AND alerted_at IS NULL RETURNING id`)
    : await db.execute(sql`UPDATE kobo_connectors SET alerted_at = now() WHERE country_id = ${input.countryId} AND alerted_at IS NULL RETURNING country_id`);
  if (!claim.rows.length) return count;
  const subject = `[MDP] KoBo ingestion: ${count} consecutive failures${name ? ` (${name})` : ""}`;
  const text = [
    `The ingestion of ${name ? `the form "${name}"` : "the KoBo connector"} failed ${count} times in a row.`,
    `Last error: ${error}`,
    "See the ingestion journal in the administration console.",
    "",
    `L'ingestion ${name ? `du formulaire "${name}"` : "du connecteur KoBo"} a echoue ${count} fois de suite.`,
    `Derniere erreur : ${error}`,
    "Consultez le journal d'ingestion dans la console d'administration.",
  ].join("\n");
  try {
    if (to.length) await alert({ kind: "ingestion.failure", countryId: input.countryId, to, subject, text, formId: input.formId ?? null, consecutiveFailures: count });
    await logIngestion(db, { countryId: input.countryId, formId: input.formId ?? null, source: "connector", result: "alert", details: { consecutiveFailures: count, recipients: to.length, threshold } });
  } catch (err) {
    // Re-arm so that the next failure tries again.
    if (input.formId) await db.execute(sql`UPDATE forms SET alerted_at = NULL WHERE id = ${input.formId}`);
    else await db.execute(sql`UPDATE kobo_connectors SET alerted_at = NULL WHERE country_id = ${input.countryId}`);
    await logIngestion(db, { countryId: input.countryId, formId: input.formId ?? null, source: "connector", result: "failure", error: `alert could not be queued: ${(err as Error).message}` });
  }
  return count;
}

export async function recordSuccess(db: Executor, input: { countryId: string; formId?: string | null }): Promise<void> {
  if (input.formId) {
    await db.execute(sql`UPDATE forms SET consecutive_failures = 0, alerted_at = NULL, last_error = NULL WHERE id = ${input.formId} AND (consecutive_failures <> 0 OR alerted_at IS NOT NULL OR last_error IS NOT NULL)`);
  } else {
    await db.execute(sql`UPDATE kobo_connectors SET consecutive_failures = 0, alerted_at = NULL, last_error = NULL WHERE country_id = ${input.countryId} AND (consecutive_failures <> 0 OR alerted_at IS NOT NULL)`);
  }
}
