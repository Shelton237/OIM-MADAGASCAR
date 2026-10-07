import type { Localized } from "../types";

/** Picks the label for a locale, falling back to the other languages then to the given default. */
export function localized(label: Localized | null | undefined, locale: string, fallback = ""): string {
  if (label === null || label === undefined) return fallback;
  if (typeof label === "string") return label;
  const exact = label[locale] ?? label[locale.split("-")[0] ?? ""];
  if (exact) return exact;
  const first = Object.values(label).find((v) => v && v.trim() !== "");
  return first ?? fallback;
}
