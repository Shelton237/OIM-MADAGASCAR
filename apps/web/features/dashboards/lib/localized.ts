import type { Indicator, Localized } from "../types";

/** Picks the label for a locale, falling back to the other languages then to the given default. */
export function localized(label: Localized | null | undefined, locale: string, fallback = ""): string {
  if (label === null || label === undefined) return fallback;
  if (typeof label === "string") return label;
  const exact = label[locale] ?? label[locale.split("-")[0] ?? ""];
  if (exact) return exact;
  const first = Object.values(label).find((v) => v && v.trim() !== "");
  return first ?? fallback;
}

const variants = (l: Localized | null | undefined): string[] => (l === null || l === undefined ? [] : typeof l === "string" ? [l] : Object.values(l));
const same = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/**
 * Title of a widget in the interface language. Titles are stored as a single string; when a title is empty or only
 * repeats the name of its indicator in one of the languages (as in the factory compositions), the indicator label of
 * the interface language is shown instead. A title written by a user is shown as typed.
 */
export function widgetTitle(title: string, indicator: Pick<Indicator, "label" | "nameI18n"> | undefined, locale: string, fallback = ""): string {
  const typed = title.trim();
  if (!indicator) return typed || fallback;
  const label = localized(indicator.nameI18n ?? indicator.label, locale) || localized(indicator.label, locale);
  if (!typed) return label || fallback;
  const names = [...variants(indicator.label), ...variants(indicator.nameI18n)];
  return label && names.some((n) => n && same(n, typed)) ? label : typed;
}
