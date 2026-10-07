"use client";

import { useEffect, useState } from "react";

/** Colours read from the CSS tokens at runtime, so charts follow the light and dark themes (00 sections 2 and 8). */
export interface ChartColors {
  ink: string;
  ink2: string;
  ink3: string;
  line: string;
  line2: string;
  surface: string;
  brand: string;
  brandDeep: string;
  series2: string;
  warn: string;
  ok: string;
  danger: string;
  /** Categorical palette for donuts and stacked bars; always paired with patterns and labels (R-NF-20). */
  categories: string[];
}

/** Light-theme values of the design system; used on the server and when a token is missing. */
export const FALLBACK_COLORS: ChartColors = {
  ink: "#444444",
  ink2: "#555555",
  ink3: "#656565",
  line: "#d9d9d9",
  line2: "#e9e9e9",
  surface: "#ffffff",
  brand: "#0033a0",
  brandDeep: "#00105b",
  series2: "#2478cc",
  warn: "#fa9d27",
  ok: "#00729e",
  danger: "#c5293d",
  categories: ["#0033a0", "#2478cc", "#00729e", "#759aD4", "#00105b", "#ff8d57"],
};

const TOKENS: [keyof Omit<ChartColors, "categories">, string][] = [
  ["ink", "--ink"],
  ["ink2", "--ink-2"],
  ["ink3", "--ink-3"],
  ["line", "--line"],
  ["line2", "--line-2"],
  ["surface", "--surface"],
  ["brand", "--brand"],
  ["brandDeep", "--brand-deep"],
  ["series2", "--series-2"],
  ["warn", "--warn"],
  ["ok", "--ok"],
  ["danger", "--danger"],
];

/** Series 1 to 6 per theme. Orange 600 is allowed for secondary chart series by the palette notes (00 section 2.3). */
const CATEGORY_TOKENS = ["--brand", "--series-2", "--ok", "--chart-4", "--brand-deep", "--chart-6"];

export function readChartColors(root: HTMLElement = document.documentElement): ChartColors {
  const style = getComputedStyle(root);
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const out = { ...FALLBACK_COLORS } as ChartColors;
  for (const [key, token] of TOKENS) (out as unknown as Record<string, string>)[key] = read(token, FALLBACK_COLORS[key]);
  out.categories = CATEGORY_TOKENS.map((token, i) => read(token, FALLBACK_COLORS.categories[i] as string));
  return out;
}

export function useChartColors(): ChartColors {
  const [colors, setColors] = useState<ChartColors>(FALLBACK_COLORS);
  useEffect(() => {
    const update = () => setColors(readChartColors());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    media?.addEventListener?.("change", update);
    return () => {
      observer.disconnect();
      media?.removeEventListener?.("change", update);
    };
  }, []);
  return colors;
}

/** Line styles cycled over the series so that series differ by more than colour (00 section 5.11). */
export const LINE_STYLES = [
  { type: "solid", symbol: "circle" },
  { type: "dashed", symbol: "rect" },
  { type: "dotted", symbol: "triangle" },
  { type: "dashed", symbol: "diamond" },
] as const;
