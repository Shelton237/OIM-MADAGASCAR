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
