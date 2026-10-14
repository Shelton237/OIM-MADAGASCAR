/**
 * Geometry of the SVG flow map (approved mockup, docx/mdp-v2.html, drawMap): plate carree scaled by cos(19 degrees), 620
 * units wide; arcs as quadratic curves with arrowheads; equal-area symbols; pan and zoom of the view box.
 * Nothing here holds a colour: colours come from the `--map-*` tokens (palette.ts).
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

/** Inverse of `project` (used to fit the view on a bounding box given in degrees). */
export function unproject({ x, y }: Pt): [number, number] {
  return [LON0 + (x / W) * (LON1 - LON0), LAT0 - (y / W) * ((LON1 - LON0) * K)];
}

export function ringPath(ring: readonly number[][], to: (p: readonly [number, number]) => Pt = project): string {
  return (
    ring
      .map((p, i) => {
        const { x, y } = to([p[0] as number, p[1] as number]);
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

// ------------------------------------------------------------------------------------------------ arcs

export interface ArcGeometry {
  /** SVG path of the curve (ends trimmed so that the arrowhead touches the symbol, not its centre). */
  d: string;
  /** Tip of the arrowhead and direction of the curve there (radians). */
  tip: Pt;
  angle: number;
  /** Point of the curve at mid-course (label and tooltip anchor). */
  mid: Pt;
  /** Approximate length in view units (particle animation). */
  length: number;
}

const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);

/**
 * Quadratic arc from a to b bent to the left of the travel direction by `bend` (share of the chord). Arcs a->b and b->a bend
 * to opposite sides, so entries and exits between the same places never overlap. `trimStart` / `trimEnd` shorten the curve.
 */
export function arcGeometry(a: Pt, b: Pt, bend = 0.22, trimStart = 0, trimEnd = 0): ArcGeometry {
  const c = { x: (a.x + b.x) / 2 + (b.y - a.y) * bend, y: (a.y + b.y) / 2 - (b.x - a.x) * bend };
  const towards = (p: Pt, q: Pt, d: number): Pt => {
    const len = dist(p, q) || 1;
    return { x: p.x + ((q.x - p.x) / len) * d, y: p.y + ((q.y - p.y) / len) * d };
  };
  const chord = dist(a, b);
  const s = trimStart > 0 && chord > trimStart * 2 ? towards(a, c, trimStart) : a;
  const e = trimEnd > 0 && chord > trimEnd * 2 ? towards(b, c, trimEnd) : b;
  const at = (t: number): Pt => ({ x: (1 - t) ** 2 * s.x + 2 * (1 - t) * t * c.x + t ** 2 * e.x, y: (1 - t) ** 2 * s.y + 2 * (1 - t) * t * c.y + t ** 2 * e.y });
  const f = (n: number) => n.toFixed(1);
  return {
    d: `M${f(s.x)} ${f(s.y)} Q${f(c.x)} ${f(c.y)} ${f(e.x)} ${f(e.y)}`,
    tip: e,
    angle: Math.atan2(e.y - c.y, e.x - c.x),
    mid: at(0.5),
    length: dist(s, c) + dist(c, e),
  };
}

/** Triangle of an arrowhead whose tip is at `tip`, pointing along `angle`. */
export function arrowHead(tip: Pt, angle: number, size: number): string {
  const back = { x: tip.x - Math.cos(angle) * size, y: tip.y - Math.sin(angle) * size };
  const half = size * 0.55;
  const nx = -Math.sin(angle) * half;
  const ny = Math.cos(angle) * half;
  const f = (n: number) => n.toFixed(1);
  return `M${f(tip.x)} ${f(tip.y)} L${f(back.x + nx)} ${f(back.y + ny)} L${f(back.x - nx)} ${f(back.y - ny)} Z`;
}

/**
 * Arc width on a FIXED scale: `scaleMax` is the largest pair over every period of the step (GET /map/flows), so a width means
 * the same volume whatever the period shown. Area-like (square root) so that small flows stay visible.
 */
export const FLOW_MIN_WIDTH = 1.2;
export const FLOW_MAX_WIDTH = 11;
export function flowWidth(value: number, scaleMax: number): number {
  if (!(value > 0) || !(scaleMax > 0)) return 0;
  return Number((FLOW_MIN_WIDTH + Math.sqrt(Math.min(1, value / scaleMax)) * (FLOW_MAX_WIDTH - FLOW_MIN_WIDTH)).toFixed(2));
}

/** Opacity grows with the volume (strong flows stand out, weak ones recede). */
export function flowOpacity(value: number, scaleMax: number): number {
  if (!(value > 0) || !(scaleMax > 0)) return 0;
  return Number((0.4 + 0.5 * Math.sqrt(Math.min(1, value / scaleMax))).toFixed(2));
}

/** Seconds for a particle to travel along an arc: the larger the flow, the faster. */
export function particleSeconds(value: number, scaleMax: number): number {
  if (!(value > 0) || !(scaleMax > 0)) return 0;
  return Number((3.6 - 2.6 * Math.sqrt(Math.min(1, value / scaleMax))).toFixed(2));
}

/** Three sample widths for the legend (small, medium, largest flow of the scale). */
export function flowSamples(scaleMax: number): { value: number; width: number }[] {
  if (!(scaleMax > 0)) return [];
  const nice = (v: number) => Number(v.toPrecision(v >= 10 ? 2 : 1));
  const values = [...new Set([0.1, 0.4, 1].map((k) => Math.max(1, nice(scaleMax * k))))];
  return values.map((value) => ({ value, width: flowWidth(value, scaleMax) }));
}

// --------------------------------------------------------------------------------------------- symbols

export type SymbolShape = "circle" | "triangle" | "square" | "diamond";

/** Shape of a site symbol (never colour alone): airport triangle, port diamond, bus station or road square, others circle. */
export function shapeOf(symbol: string | undefined): SymbolShape {
  switch (symbol) {
    case "airport":
      return "triangle";
    case "port":
      return "diamond";
    case "bus":
    case "road":
      return "square";
    default:
      return "circle";
  }
}

/** Path of a symbol whose AREA equals the circle of radius r (sizes stay comparable across shapes). */
export function symbolPath(shape: SymbolShape, x: number, y: number, r: number): string {
  const f = (n: number) => n.toFixed(2);
  if (shape === "square" || shape === "diamond") {
    const half = (r * Math.sqrt(Math.PI)) / 2;
    if (shape === "square") return `M${f(x - half)} ${f(y - half)}h${f(2 * half)}v${f(2 * half)}h${f(-2 * half)}Z`;
    const d = half * Math.SQRT2;
    return `M${f(x)} ${f(y - d)}L${f(x + d)} ${f(y)}L${f(x)} ${f(y + d)}L${f(x - d)} ${f(y)}Z`;
  }
  if (shape === "triangle") {
    const side = r * Math.sqrt((4 * Math.PI) / Math.sqrt(3));
    const h = (side * Math.sqrt(3)) / 2;
    // Centroid at (x, y): apex at 2/3 of the height above it.
    return `M${f(x)} ${f(y - (2 * h) / 3)}L${f(x + side / 2)} ${f(y + h / 3)}L${f(x - side / 2)} ${f(y + h / 3)}Z`;
  }
  return `M${f(x - r)} ${f(y)}a${f(r)} ${f(r)} 0 1 0 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 0 ${f(-2 * r)} 0Z`;
}

// ---------------------------------------------------------------------------------------------- clusters

export interface ClusterInput {
  id: string;
  x: number;
  y: number;
  value: number;
}

/**
 * Groups symbols closer than `threshold` view units (greedy, largest first). Called with a threshold divided by the zoom
 * scale, so that a hub separates into its points when the user zooms in.
 */
export function clusterPoints<T extends ClusterInput>(points: readonly T[], threshold: number): T[][] {
  const order = [...points].sort((a, b) => b.value - a.value || a.id.localeCompare(b.id));
  const taken = new Set<string>();
  const groups: T[][] = [];
  for (const p of order) {
    if (taken.has(p.id)) continue;
    const group = order.filter((q) => !taken.has(q.id) && dist(p, q) <= threshold);
    for (const q of group) taken.add(q.id);
    groups.push(group);
  }
  return groups;
}

// ------------------------------------------------------------------------------------------------- view

/** Visible part of the map: centre in view units and zoom scale (1 = the whole country, as in the mockup). */
export interface View {
  cx: number;
  cy: number;
  scale: number;
}

export const HOME_VIEW: View = { cx: W / 2, cy: H / 2, scale: 1 };
/** Zooming out below 1 reveals the neighbouring countries and islands (geographic context). */
export const MIN_SCALE = 0.55;
export const MAX_SCALE = 24;

export function viewBox(v: View): { x: number; y: number; w: number; h: number } {
  const w = W / v.scale;
  const h = H / v.scale;
  return { x: v.cx - w / 2, y: v.cy - h / 2, w, h };
}

/** Keeps the scale within bounds and the centre over the map or its surroundings. */
export function clampView(v: View): View {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale));
  const cx = Math.min(W * 1.5, Math.max(-W * 0.5, v.cx));
  const cy = Math.min(H * 1.25, Math.max(-H * 0.25, v.cy));
  return { cx, cy, scale };
}

/** Zoom by `factor` keeping the point `p` (view units) under the cursor. */
export function zoomAround(v: View, factor: number, p: Pt): View {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * factor));
  const k = v.scale / scale;
  return clampView({ cx: p.x + (v.cx - p.x) * k, cy: p.y + (v.cy - p.y) * k, scale });
}

/** View that shows the box [x0, y0, x1, y1] (view units) with a margin, within the zoom bounds. */
export function fitBox(x0: number, y0: number, x1: number, y1: number, margin = 0.25, maxScale = MAX_SCALE): View {
  const w = Math.max(1, (x1 - x0) * (1 + margin * 2));
  const h = Math.max(1, (y1 - y0) * (1 + margin * 2));
  const scale = Math.min(maxScale, W / w, H / h);
  return clampView({ cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, scale });
}

/** Interpolation of two views for an animated move (the scale is interpolated geometrically). */
export function lerpView(a: View, b: View, t: number): View {
  const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
  return { cx: a.cx + (b.cx - a.cx) * e, cy: a.cy + (b.cy - a.cy) * e, scale: a.scale * (b.scale / a.scale) ** e };
}
