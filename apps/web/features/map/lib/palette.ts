/**
 * Colours of the map. They come from the design tokens (apps/web/features/shell/styles/tokens.css, `--map-*` family):
 * the SVG map uses `var(--map-…)` directly; the WebGL map, the PNG export and the canvas images read the computed values
 * with `readMapColors()` (same approach as features/dashboards/charts/theme.ts). The fallback below mirrors the light
 * theme and is used only on the server, in tests, or when a token is missing.
 */
export type MapTheme = "light" | "dark";

/** Number of classes of the sequential ramp (`--map-ramp-1` to `--map-ramp-5`). */
export const RAMP_SIZE = 5;

export interface MapColors {
  sea: string;
  land: string;
  /** Neighbouring countries and islands (geographic context). */
  landMuted: string;
  coast: string;
  boundary: string;
  /** Sequential ramp, class 1 (weakest) to class 5 (strongest). */
  ramp: string[];
  /** Lines of the "no data" hatch. */
  nodata: string;
  flowIn: string;
  flowOut: string;
  poeFill: string;
  poeStroke: string;
  /** Halo drawn around alert outlines, selection and symbols. */
  alertHalo: string;
  labelInk: string;
  labelHalo: string;
  ink2: string;
  surface: string;
  brand: string;
  brandDeep: string;
  onSolid: string;
  danger: string;
  warn: string;
  warnInk: string;
}

type Scalar = Exclude<keyof MapColors, "ramp">;

/** CSS custom property of each colour. */
export const MAP_TOKENS: Record<Scalar, string> = {
  sea: "--map-sea",
  land: "--map-land",
  landMuted: "--map-land-muted",
  coast: "--map-coast",
  boundary: "--map-boundary",
  nodata: "--map-nodata",
  flowIn: "--map-flow-in",
  flowOut: "--map-flow-out",
  poeFill: "--map-poe-fill",
  poeStroke: "--map-poe-stroke",
  alertHalo: "--map-alert-halo",
  labelInk: "--map-label-ink",
  labelHalo: "--map-label-halo",
  ink2: "--ink-2",
  surface: "--surface",
  brand: "--brand",
  brandDeep: "--brand-deep",
  onSolid: "--on-solid",
  danger: "--danger",
  warn: "--warn",
  warnInk: "--warn-ink",
};

export const rampToken = (slot: number): string => `--map-ramp-${Math.min(RAMP_SIZE, Math.max(1, Math.round(slot)))}`;

/** `var(--token)` for inline SVG styles. */
export const cssVar = (token: string): string => `var(${token})`;
export const mapVar = (key: Scalar): string => cssVar(MAP_TOKENS[key]);
export const rampVar = (slot: number): string => cssVar(rampToken(slot));

/** Light-theme values of the tokens (tokens.css); used only when the computed style is unavailable. */
export const FALLBACK_MAP_COLORS: MapColors = {
  sea: "#e4ecf5",
  land: "#f6f3ec",
  landMuted: "#e7e3da",
  coast: "#6b84a8",
  boundary: "#ffffff",
  ramp: ["#d1d6f2", "#a6b1e3", "#758bd2", "#3a68bf", "#0d4388"],
  nodata: "#9a968c",
  flowIn: "#1f4fd8",
  flowOut: "#a8650f",
  poeFill: "#fbf1df",
  poeStroke: "#8f5710",
  alertHalo: "#ffffff",
  labelInk: "#0e1b2e",
  labelHalo: "#ffffff",
  ink2: "#44556b",
  surface: "#ffffff",
  brand: "#1f4fd8",
  brandDeep: "#0b2b5b",
  onSolid: "#ffffff",
  danger: "#b3382b",
  warn: "#b8751a",
  warnInk: "#8f5710",
};

/** Computed token values of the current theme. */
export function readMapColors(root: HTMLElement | null = typeof document !== "undefined" ? document.documentElement : null): MapColors {
  if (!root || typeof getComputedStyle !== "function") return FALLBACK_MAP_COLORS;
  const style = getComputedStyle(root);
  const read = (token: string, fallback: string) => style.getPropertyValue(token).trim() || fallback;
  const out = { ...FALLBACK_MAP_COLORS, ramp: [...FALLBACK_MAP_COLORS.ramp] };
  for (const key of Object.keys(MAP_TOKENS) as Scalar[]) out[key] = read(MAP_TOKENS[key], FALLBACK_MAP_COLORS[key]);
  out.ramp = FALLBACK_MAP_COLORS.ramp.map((fallback, i) => read(rampToken(i + 1), fallback));
  return out;
}

/** Light-theme value of each token known to the map (the PNG export is always drawn in the light theme). */
export const LIGHT_TOKEN_VALUES: Readonly<Record<string, string>> = Object.fromEntries([
  ...(Object.keys(MAP_TOKENS) as Scalar[]).map((key) => [MAP_TOKENS[key], FALLBACK_MAP_COLORS[key]]),
  ...FALLBACK_MAP_COLORS.ramp.map((color, i) => [rampToken(i + 1), color]),
]);

/**
 * Replaces every `var(--token)` of a serialized SVG by a value (standalone image for the PNG export): `lookup` first (the light
 * theme values for the export), then the computed style of the page.
 */
export function inlineCssVars(markup: string, lookup: Readonly<Record<string, string>> = {}, root: HTMLElement | null = typeof document !== "undefined" ? document.documentElement : null): string {
  const style = root && typeof getComputedStyle === "function" ? getComputedStyle(root) : null;
  return markup.replace(/var\((--[a-z0-9-]+)(?:,\s*([^)]+))?\)/gi, (whole, name: string, fallback?: string) => lookup[name] ?? (style?.getPropertyValue(name).trim() || fallback?.trim() || whole));
}

/** Ramp slots (1 to 5) used when fewer than five classes are requested: spaced steps keep the lightness gaps large. */
const SLOTS: Record<number, readonly number[]> = {
  1: [3],
  2: [1, 5],
  3: [1, 3, 5],
  4: [1, 2, 4, 5],
  5: [1, 2, 3, 4, 5],
};

/** Ramp slot (1 to 5) for the class `index` (1-based) when the legend has `count` classes. */
export function slotFor(index: number, count: number): number {
  const picks = SLOTS[Math.min(RAMP_SIZE, Math.max(1, count))] as readonly number[];
  return picks[Math.min(picks.length, Math.max(1, index)) - 1] as number;
}

export function colorForSlot(colors: MapColors, slot: number): string {
  return colors.ramp[Math.min(RAMP_SIZE, Math.max(1, slot)) - 1] as string;
}

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`Invalid colour: ${hex}`);
  const n = parseInt(m[1] as string, 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** WCAG 2.x contrast ratio. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Text colour with the best contrast on `background`, chosen between two candidates. */
export function textColorOn(background: string, dark: string, light: string): string {
  return contrastRatio(background, dark) >= contrastRatio(background, light) ? dark : light;
}

/** CIE L* of a colour, used to check that the ramp stays ordered in greyscale (R-NF-20). */
export function lightness(hex: string): number {
  const y = luminance(hex);
  return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y;
}
