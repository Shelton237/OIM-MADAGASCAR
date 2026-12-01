import { sql } from "drizzle-orm";
import { enqueueNotification, type Db, type GatewayRecipient } from "@mdp/db";

/**
 * Watch over the quarantine of unresolved places (R-GEO-3): submissions whose place is not recognised wait in the
 * console until a person maps the label, and nobody was told. This job tells them, in three steps:
 *
 *   new         a label entered the quarantine: the administrators and the analysts of the project are notified;
 *   reminder    still open after QUARANTINE_REMINDER_HOURS (24): the same people are reminded;
 *   escalation  still open after QUARANTINE_ESCALATION_HOURS (48): the project managers are told as well.
 *
 * No state is stored. The step of a label comes from its age, and the notification gateway never queues the same
 * dedupe key twice for a recipient and a channel (ADR-0021): the key names the step and the newest label that reached
 * it, so one message goes out when a label reaches a step, however often the job runs. A label that is resolved
 * leaves the open set and is never mentioned again.
 *
 * Messages carry counts and a link to the console, never a label: a label is typed by an enumerator and may hold
 * anything (R-NF-15).
 */

export const QUARANTINE_STEPS = ["new", "reminder", "escalation"] as const;
export type QuarantineStep = (typeof QUARANTINE_STEPS)[number];

export interface QuarantineWatchConfig {
  reminderHours: number;
  escalationHours: number;
}

export const DEFAULT_QUARANTINE_WATCH: QuarantineWatchConfig = { reminderHours: 24, escalationHours: 48 };

/** Default schedule: every hour, at minute 12. Override with QUARANTINE_WATCH_CRON. */
export const DEFAULT_QUARANTINE_WATCH_CRON = "12 * * * *";

const hours = (value: string | undefined, fallback: number): number => {
  const n = Number(value?.trim());
  return value?.trim() && Number.isInteger(n) && n >= 1 && n <= 24 * 90 ? n : fallback;
};

/** Delays from the environment. An escalation that would not come after the reminder falls back to the defaults. */
export function quarantineWatchConfig(env: Record<string, string | undefined> = process.env): QuarantineWatchConfig {
  const reminderHours = hours(env.QUARANTINE_REMINDER_HOURS, DEFAULT_QUARANTINE_WATCH.reminderHours);
  const escalationHours = hours(env.QUARANTINE_ESCALATION_HOURS, DEFAULT_QUARANTINE_WATCH.escalationHours);
  return escalationHours > reminderHours ? { reminderHours, escalationHours } : { ...DEFAULT_QUARANTINE_WATCH };
}

/** Cron of the watch; unset or empty gives the default, "off" disables it. */
export function quarantineWatchCron(env: Record<string, string | undefined> = process.env): string | null {
  const value = env.QUARANTINE_WATCH_CRON?.trim();
  if (value === undefined || value === "") return DEFAULT_QUARANTINE_WATCH_CRON;
  return value.toLowerCase() === "off" ? null : value;
}

export interface OpenPlace {
  id: string;
  countryId: string;
  projectIds: readonly string[];
  occurrences: number;
  firstSeenAt: Date;
}

export interface QuarantineNotice {
  step: QuarantineStep;
  countryId: string;
  /** Null: labels that no project claims (form not attached to a project yet). */
  projectId: string | null;
  /** Labels of the project in this step, and the submissions waiting on them. */
  places: number;
  submissions: number;
  /** Every open label of the project, all steps together, for the body of the message. */
  openPlaces: number;
  openSubmissions: number;
  /** Hours the oldest label of this step has been waiting. */
  oldestHours: number;
  dedupeKey: string;
}

export function stepOf(firstSeenAt: Date, now: Date, config: QuarantineWatchConfig): QuarantineStep {
  const age = (now.getTime() - firstSeenAt.getTime()) / 3_600_000;
  return age >= config.escalationHours ? "escalation" : age >= config.reminderHours ? "reminder" : "new";
}

/**
 * One notice per project and step that holds at least one open label. Pure: the same open set and clock always give
 * the same notices and the same keys, which is what makes repeated runs silent.
 */
export function planQuarantineNotices(open: readonly OpenPlace[], now: Date, config: QuarantineWatchConfig): QuarantineNotice[] {
  const groups = new Map<string, { countryId: string; projectId: string | null; places: OpenPlace[] }>();
  for (const place of open) {
    for (const projectId of place.projectIds.length ? place.projectIds : [null]) {
      const key = `${place.countryId}|${projectId ?? ""}`;
      const group = groups.get(key) ?? { countryId: place.countryId, projectId, places: [] };
      group.places.push(place);
      groups.set(key, group);
    }
  }
  const notices: QuarantineNotice[] = [];
  for (const group of groups.values()) {
    const openSubmissions = group.places.reduce((n, p) => n + p.occurrences, 0);
    for (const step of QUARANTINE_STEPS) {
      const inStep = group.places.filter((p) => stepOf(p.firstSeenAt, now, config) === step);
      if (!inStep.length) continue;
      // The newest label of the step names the message: a later label reaching the step gives a new key, a later run
      // over the same labels gives the same one.
      const newest = inStep.reduce((a, b) => (b.firstSeenAt.getTime() > a.firstSeenAt.getTime() || (b.firstSeenAt.getTime() === a.firstSeenAt.getTime() && b.id > a.id) ? b : a));
      const oldest = inStep.reduce((a, b) => (b.firstSeenAt.getTime() < a.firstSeenAt.getTime() ? b : a));
      notices.push({
        step,
        countryId: group.countryId,
        projectId: group.projectId,
        places: inStep.length,
        submissions: inStep.reduce((n, p) => n + p.occurrences, 0),
        openPlaces: group.places.length,
        openSubmissions,
        oldestHours: Math.floor((now.getTime() - oldest.firstSeenAt.getTime()) / 3_600_000),
        dedupeKey: `quarantine:${step}:${group.projectId ?? group.countryId}:${newest.id}`,
      });
    }
  }
  return notices;
}

/** Who is told at each step. Roles apply to the project of the notice; without a project only administrators are told. */
export function quarantineRecipients(step: QuarantineStep): GatewayRecipient[] {
  const base: GatewayRecipient[] = [{ kind: "administrators" }, { kind: "role", role: "country_analyst" }];
  return step === "escalation" ? [...base, { kind: "role", role: "project_manager" }] : base;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Subject and body, English then French as the other ingestion alerts. Counts only, no label. */
export function quarantineMessage(notice: QuarantineNotice, projectName: string | null): { subject: string; text: string } {
  const where = projectName ? ` (${projectName})` : "";
  const head = { new: "Places to resolve", reminder: "Reminder: places still to resolve", escalation: "Escalation: places unresolved" }[notice.step];
  const en = [
    notice.step === "new"
      ? `${plural(notice.places, "new place label is", "new place labels are")} not recognised${where}: ${plural(notice.submissions, "submission is", "submissions are")} waiting.`
      : `${plural(notice.places, "place label has", "place labels have")} been waiting for more than ${notice.oldestHours} hours${where}: ${plural(notice.submissions, "submission is", "submissions are")} still out of the figures.`,
    `Open in total: ${plural(notice.openPlaces, "label", "labels")}, ${plural(notice.openSubmissions, "submission", "submissions")}.`,
    "Map each label to its place in the administration console: the waiting submissions then join the figures.",
  ];
  const fr = [
    notice.step === "new"
      ? `${plural(notice.places, "nouveau lieu n'est pas reconnu", "nouveaux lieux ne sont pas reconnus")}${where} : ${plural(notice.submissions, "fiche est", "fiches sont")} en attente.`
      : `${plural(notice.places, "lieu attend", "lieux attendent")} depuis plus de ${notice.oldestHours} heures${where} : ${plural(notice.submissions, "fiche reste", "fiches restent")} hors des chiffres.`,
    `Total en attente : ${plural(notice.openPlaces, "lieu", "lieux")}, ${plural(notice.openSubmissions, "fiche", "fiches")}.`,
    "Rattachez chaque lieu dans la console d'administration : les fiches en attente rejoignent alors les chiffres.",
  ];
  return { subject: `[MDP] ${head}${where}: ${notice.places}`, text: [...en, "", ...fr].join("\n") };
}

export interface QuarantineWatchResult {
  open: number;
  notices: number;
  queued: number;
}

/** Reads the open labels, plans the notices and hands them to the gateway. Safe to run as often as wanted. */
export async function runQuarantineWatch(db: Db, opts: { now?: Date; config?: QuarantineWatchConfig } = {}): Promise<QuarantineWatchResult> {
  const now = opts.now ?? new Date();
  const config = opts.config ?? quarantineWatchConfig();
  const rows = (
    await db.execute(sql`
      SELECT q.id, q.country_id, q.occurrences, q.first_seen_at,
             ARRAY(SELECT p.id FROM projects p WHERE p.id = ANY(q.project_ids) AND p.status = 'active') AS project_ids
        FROM location_quarantine q
       WHERE q.status = 'open'`)
  ).rows as { id: string; country_id: string; occurrences: number; first_seen_at: Date | string; project_ids: string[] }[];
  const open: OpenPlace[] = rows.map((r) => ({
    id: r.id,
    countryId: r.country_id,
    projectIds: r.project_ids ?? [],
    occurrences: Number(r.occurrences),
    firstSeenAt: new Date(r.first_seen_at),
  }));
  const notices = planQuarantineNotices(open, now, config);
  if (!notices.length) return { open: open.length, notices: 0, queued: 0 };

  const ids = [...new Set(notices.map((n) => n.projectId).filter((id): id is string => id !== null))];
  const names = new Map<string, string>();
  if (ids.length) {
    const found = (await db.execute(sql`SELECT id, name FROM projects WHERE id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`)).rows as { id: string; name: string }[];
    for (const p of found) names.set(p.id, p.name);
  }
  let queued = 0;
  for (const notice of notices) {
    const { subject, text } = quarantineMessage(notice, notice.projectId ? (names.get(notice.projectId) ?? null) : null);
    queued += await db.transaction((tx) =>
      enqueueNotification(tx, {
        source: "ingestion",
        event: "ingestion_failure",
        countryId: notice.countryId,
        projectId: notice.projectId,
        priority: notice.step === "escalation" ? "critical" : "normal",
        recipients: quarantineRecipients(notice.step),
        payload: { subject, text, formId: null, consecutiveFailures: 0, link: "/admin/geo" },
        dedupeKey: notice.dedupeKey,
        now,
      }),
    );
  }
  return { open: open.length, notices: notices.length, queued };
}
