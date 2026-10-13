/** Readable key (under `val.lastAction`) of the raw last-action code of a batch; null for an unknown code. */
const KNOWN = ["created", "ingested", "provisional", "under_review", "validated", "published", "rejected", "submitted", "review_started", "reopened"] as const;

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
} as const;

export function historyActionKey(action: string): (typeof HISTORY_ACTIONS)[keyof typeof HISTORY_ACTIONS] | null {
  return (HISTORY_ACTIONS as Record<string, (typeof HISTORY_ACTIONS)[keyof typeof HISTORY_ACTIONS]>)[action] ?? null;
}
