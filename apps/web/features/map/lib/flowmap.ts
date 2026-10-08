/**
 * Geometry and colour rules of the flow map drawn as in the approved mockup (docx/mdp-v2.html, drawMap):
 * plate carree scaled by cos(19 degrees), 620 units wide, 6-blue ramp, arcs as quadratic curves.
 */
export const LON0 = 42.9;
export const LON1 = 50.8;
export const LAT0 = -11.7;
export const W = 620;
const K = Math.cos((-19 * Math.PI) / 180);
export const H = Math.round(((LAT0 + 25.9) / ((LON1 - LON0) * K)) * W);

export interface Pt {
  x: number;
  y: number;
}

export function project([lon, lat]: readonly [number, number]): Pt {
  return { x: ((lon - LON0) / (LON1 - LON0)) * W, y: ((LAT0 - lat) / ((LON1 - LON0) * K)) * W };
}

export function ringPath(ring: readonly number[][]): string {
  return (
    ring
      .map((p, i) => {
        const { x, y } = project([p[0] as number, p[1] as number]);
        return `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join("") + "Z"
  );
}

/** Ray casting on [lon, lat] rings. */
export function ringContains(ring: readonly number[][], [x, y]: readonly [number, number]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as [number, number];
    const [xj, yj] = ring[j] as [number, number];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Index (0 to 5) of the ramp colour of a value: square-root scale on the largest value, first class skipped as in the mockup. */
export function fillIndex(value: number, max: number): number {
  return Math.min(5, 1 + Math.floor(Math.sqrt(value / max) * 5));
}

export function arcPath(a: Pt, b: Pt): string {
  const cx = (a.x + b.x) / 2 + (b.y - a.y) * 0.25;
  const cy = (a.y + b.y) / 2 - (b.x - a.x) * 0.25;
  return `M${a.x.toFixed(1)} ${a.y.toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
}

export const arcWidth = (value: number, total: number): number => Number((1 + Math.sqrt(value / Math.max(1, total)) * 9).toFixed(1));

/** Radius of the hub circle (area grows with the day total, `max` being the largest day total). */
export const hubRadius = (value: number, max: number): number => 5 + Math.sqrt(Math.min(1, value / Math.max(1, max))) * 20;

export const MOCK_RAMP = {
  light: ["#D5DFF4", "#AEC0EA", "#7F98DD", "#4A6BCB", "#1F4FD8", "#0B2B5B"],
  dark: ["#1E3360", "#29468A", "#3B5EB4", "#5A7FD6", "#86A6EE", "#C4D4F6"],
} as const;

export const MOCK_COLORS = {
  light: { sea: "#E4ECF5", land: "#F6F3EC", coast: "#8DA3C0", surface: "#FFFFFF", navy: "#0B2B5B", cobalt: "#1F4FD8", amber: "#B8751A", ink: "#0E1B2E", ink2: "#44556B" },
  dark: { sea: "#0E1A2C", land: "#1A2740", coast: "#4D6B93", surface: "#13203A", navy: "#CFDCF6", cobalt: "#7FA0F0", amber: "#E0A450", ink: "#E9EEF6", ink2: "#AEBBCF" },
} as const;
