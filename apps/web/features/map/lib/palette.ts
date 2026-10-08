/** Choropleth palette (00-design-system.md section 2.4). Six monotone blues; lighter-is-stronger in the dark theme. */
export type MapTheme = "light" | "dark";

export const RAMP: Record<MapTheme, readonly string[]> = {
  light: ["#D9E0F1", "#AEC3E5", "#759AD4", "#3B689A", "#0033A0", "#00105B"],
  dark: ["#1A3F8C", "#2F63B8", "#5B86CC", "#8FB0E0", "#C2D5F0", "#EAF0FA"],
};

export interface MapColors {
  sea: string;
  land: string;
  hatch: string;
  coast: string;
  /** Dotted outline of priority units and colour of their labels. */
  priorityInk: string;
  boundary: string;
  brand: string;
  brandDeep: string;
  onSolid: string;
  danger: string;
  warn: string;
  warnInk: string;
  /** Colour of the white halo drawn around alert outlines, selection and circles. */
  halo: string;
}

export const COLORS: Record<MapTheme, MapColors> = {
  light: {
    sea: "#E4ECF5",
    land: "#F6F3EC",
    hatch: "#DDD8CA",
    coast: "#8DA3C0",
    priorityInk: "#1F2E4A",
    boundary: "#FFFFFF",
    brand: "#0033A0",
    brandDeep: "#00105B",
    onSolid: "#FFFFFF",
    danger: "#C5293D",
    warn: "#FA9D27",
    warnInk: "#8A4B00",
    halo: "#FFFFFF",
  },
  dark: {
    sea: "#00123A",
    land: "#0F2450",
    hatch: "#304969",
    coast: "#3B689A",
    priorityInk: "#C2D5F0",
    boundary: "#00123A",
    brand: "#7CB3E9",
    brandDeep: "#AEC3E5",
    onSolid: "#000D29",
    danger: "#F08A93",
    warn: "#FA9D27",
    warnInk: "#FA9D27",
    halo: "#FFFFFF",
  },
};

/** Ramp slots (1 to 6) used when fewer than six classes are requested: spaced steps keep the luminosity gaps large. */
const SLOTS: Record<number, readonly number[]> = {
  1: [3],
  2: [1, 6],
  3: [1, 4, 6],
  4: [1, 3, 5, 6],
  5: [1, 2, 4, 5, 6],
  6: [1, 2, 3, 4, 5, 6],
};

/** Ramp slot (1 to 6) for the class `index` (1-based) when the legend has `count` classes. */
export function slotFor(index: number, count: number): number {
  const picks = SLOTS[Math.min(6, Math.max(1, count))] as readonly number[];
  return picks[Math.min(picks.length, Math.max(1, index)) - 1] as number;
}

export function colorForSlot(theme: MapTheme, slot: number): string {
  return RAMP[theme][Math.min(6, Math.max(1, slot)) - 1] as string;
}

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`Invalid colour: ${hex}`);
  const n = parseInt(m[1] as string, 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** WCAG 2.x contrast ratio. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Text colour with the best contrast on `background` (light theme: brand-deep or white, >= 4.5:1 on every ramp slot). */
export function textColorOn(background: string, dark = "#00105B", light = "#FFFFFF"): string {
  return contrastRatio(background, dark) >= contrastRatio(background, light) ? dark : light;
}

/** CIE L* of a colour, used to check that the ramp stays ordered in greyscale (R-NF-20). */
export function lightness(hex: string): number {
  const y = luminance(hex);
  return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y;
}
