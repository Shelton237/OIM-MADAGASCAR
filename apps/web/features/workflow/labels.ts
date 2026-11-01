/** Readable key (under `val.lastAction`) of the raw last-action code of a batch; null for an unknown code. */
const KNOWN = [
  "created",
  "auto_created",
  "auto_attached",
  "ingested",
  "provisional",
  "under_review",
  "regional_review",
  "validated",
  "published",
  "rejected",
  "submitted",
  "review_started",
  "reopened",
] as const;

export function lastActionKey(label: string): (typeof KNOWN)[number] | null {
  const name = label.replace(/^state:/, "").replace(/^workflow\./, "");
  return (KNOWN as readonly string[]).includes(name) ? (name as (typeof KNOWN)[number]) : null;
}

/** "2 au 8 mars 2026" style range from ISO dates, built by the caller with its own formatter. */
export function parseDay(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Label of a record answer in the given locale: form choice label, then any other language, then the raw value. */
export function recordValueText(v: { value: string; label: Record<string, string> | null } | null | undefined, locale: string): string | null {
  if (!v) return null;
  const labels = v.label ?? {};
  const exact = labels[locale] ?? labels[locale.split("-")[0] ?? ""] ?? labels.default;
  if (exact && exact.trim() !== "") return exact;
  const other = Object.values(labels).find((x) => typeof x === "string" && x.trim() !== "");
  return other ?? v.value;
}

/** Readable key (under `val.history.action`) of a non-transition audit action of a batch; null for an unknown action. */
const HISTORY_ACTIONS = {
  "dataset.create": "create",
  "dataset.submissions_attach": "submissionsAttach",
  "dataset.record_corrected": "recordCorrected",
  "dataset.state_current": "stateCurrent",
  "dataset.auto_create": "autoCreate",
  "dataset.auto_attach": "autoAttach",
  "dataset.auto_followup": "autoFollowup",
  "dataset.regional_decision": "regionalDecision",
  "dataset.regional_export": "regionalExport",
} as const;

const PERIODS = ["day", "week", "month"] as const;

/** What the batching audit events carry (packages/db/src/batching.ts); unknown shapes give empty values. */
export function batchingDetails(details: unknown): {
  period: (typeof PERIODS)[number] | null;
  followUpOf: string | null;
  followUpCode: string | null;
  attached: number;
} {
  const d = (details && typeof details === "object" ? details : {}) as {
    rule?: { period?: unknown };
    followUpOf?: unknown;
    followUpCode?: unknown;
    attached?: unknown;
  };
  const period = d.rule?.period;
  return {
    period: (PERIODS as readonly unknown[]).includes(period) ? (period as (typeof PERIODS)[number]) : null,
    followUpOf: typeof d.followUpOf === "string" ? d.followUpOf : null,
    followUpCode: typeof d.followUpCode === "string" ? d.followUpCode : null,
    attached: typeof d.attached === "number" ? d.attached : 0,
  };
}

export function historyActionKey(action: string): (typeof HISTORY_ACTIONS)[keyof typeof HISTORY_ACTIONS] | null {
  return (HISTORY_ACTIONS as Record<string, (typeof HISTORY_ACTIONS)[keyof typeof HISTORY_ACTIONS]>)[action] ?? null;
}

// ---- Data trust (ADR-0019): quality flags and the freezing of validated batches ---------------------------------------

/** Flags with their own label under `valTrust.flag`; any other flag is shown as its raw code. */
const KNOWN_FLAGS = [
  "incomplete",
  "duplicate_suspected",
  "location_missing",
  "location_from_point",
  "site_unit_mismatch",
  "event_time_from_submission",
  "event_time_fallback",
  "event_time_invalid",
  "event_time_future",
  "event_time_implausible",
  "subject_count_invalid",
  "normalisation_error",
] as const;
export type KnownFlag = (typeof KNOWN_FLAGS)[number];
/** Mirrors INFORMATIONAL_QUALITY_FLAGS of @mdp/shared: how a record was normalised, not a problem with it. */
const INFORMATIONAL_FLAGS: readonly string[] = ["location_from_point", "event_time_from_submission"];
const RULE_FLAG = /^(range|required|regex|outlier):(.+)$/;
export type RuleKind = "range" | "required" | "regex" | "outlier";

export type QualityFlagLabel =
  | { kind: "flag"; key: KnownFlag; field: null; anomaly: boolean }
  | { kind: "rule"; key: RuleKind; field: string; anomaly: true }
  | { kind: "other"; key: null; field: string; anomaly: boolean };

/** How to label a quality flag of a record: a known flag, a failed rule on a field, or an unknown code shown as is. */
export function qualityFlagLabel(flag: string): QualityFlagLabel {
  const rule = RULE_FLAG.exec(flag);
  if (rule) return { kind: "rule", key: rule[1] as RuleKind, field: rule[2] as string, anomaly: true };
  if ((KNOWN_FLAGS as readonly string[]).includes(flag)) return { kind: "flag", key: flag as KnownFlag, field: null, anomaly: !INFORMATIONAL_FLAGS.includes(flag) };
  return { kind: "other", key: null, field: flag, anomaly: !INFORMATIONAL_FLAGS.includes(flag) };
}

const SOURCE_KINDS = ["kobo_revision", "kobo_deletion", "kobo_restoration"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/** What the trust audit events of a batch carry (packages/db/src/snapshots.ts); unknown shapes give empty values. */
export function trustDetails(details: unknown): { trigger: string | null; kind: SourceKind | null; count: number; sha256: string | null } {
  const d = (details && typeof details === "object" ? details : {}) as { trigger?: unknown; kind?: unknown; count?: unknown; touchedCount?: unknown; sha256?: unknown };
  return {
    trigger: typeof d.trigger === "string" ? d.trigger : null,
    kind: (SOURCE_KINDS as readonly unknown[]).includes(d.kind) ? (d.kind as SourceKind) : null,
    count: typeof d.touchedCount === "number" ? d.touchedCount : typeof d.count === "number" ? d.count : 0,
    sha256: typeof d.sha256 === "string" ? d.sha256 : null,
  };
}

/** Short form of a sha256 for display; the full value goes in a title attribute. */
export function shortHash(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 12) : "";
}
