/**
 * Small-cell suppression of values that leave the screens (reports, AI payload, DHIS2 and file exports), with the
 * project's minimum cell size, the same threshold as the dashboards (`settings.analytics.minCellSize`, R-NF-15).
 *
 * - Primary: a cell whose base (number of records) is known and below the threshold is suppressed.
 * - Secondary: when exactly one cell of a group is suppressed, its value could be derived from the group total; the
 *   remaining cell with the smallest base (then the smallest value) is suppressed too.
 * A suppressed cell keeps its place with `value: null` and `suppressed: true`. Cells whose group is null (the
 * national total "*") are never suppressed, as on the screens.
 */

export interface SuppressibleCell {
  value: number | null;
  base?: number | null;
  suppressed?: boolean;
}

export function isBelowThreshold(base: number | null | undefined, minCellSize: number): boolean {
  return minCellSize > 0 && typeof base === "number" && Number.isFinite(base) && base > 0 && base < minCellSize;
}

export function suppressSmallCells<T extends SuppressibleCell>(cells: readonly T[], minCellSize: number, groupOf: (cell: T) => string | null): T[] {
  const out = cells.map((c) => ({ ...c }));
  if (!(minCellSize > 0)) return out;
  const groups = new Map<string, number[]>();
  out.forEach((c, i) => {
    const g = groupOf(cells[i]!);
    if (g === null) return;
    if (c.suppressed || isBelowThreshold(c.base, minCellSize)) Object.assign(c, { value: null, suppressed: true });
    groups.set(g, [...(groups.get(g) ?? []), i]);
  });
  for (const idx of groups.values()) {
    const hidden = idx.filter((i) => out[i]!.suppressed);
    if (hidden.length !== 1) continue;
    const candidates = idx
      .filter((i) => !out[i]!.suppressed && out[i]!.value !== null)
      .sort((a, b) => {
        const ba = out[a]!.base ?? Number.POSITIVE_INFINITY;
        const bb = out[b]!.base ?? Number.POSITIVE_INFINITY;
        return ba - bb || Math.abs(out[a]!.value ?? 0) - Math.abs(out[b]!.value ?? 0) || a - b;
      });
    const next = candidates[0];
    if (next !== undefined) Object.assign(out[next]!, { value: null, suppressed: true });
  }
  return out;
}
