/**
 * The project zone comes from GET /site-summary (`zone`). By convention it names the hub and its region separated
 * by " · " ("Mahajanga · Boeny"); any other text is shown as is and no hub name is deduced from it.
 */
export interface Zone {
  hub?: string;
  region?: string;
  /** The zone as written by the project. */
  text: string;
}

export function parseZone(zone: string | null | undefined): Zone | null {
  const text = zone?.trim();
  if (!text) return null;
  const parts = text
    .split("·")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 2) return { hub: parts[0], region: parts[1], text };
  return { text };
}
