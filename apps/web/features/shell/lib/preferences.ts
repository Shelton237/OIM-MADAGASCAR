/** Per-browser user preferences (language, theme), stored in plain cookies so the server can render them. */
export const LOCALES = ["fr", "en"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "fr";
export const THEMES = ["light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export const LOCALE_COOKIE = "mdp_locale";
export const THEME_COOKIE = "mdp_theme";
const ONE_YEAR = 60 * 60 * 24 * 365;

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

export function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

export function writePreference(name: string, value: string, doc: Document = document): void {
  doc.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${ONE_YEAR}; SameSite=Lax`;
}

/** Applies a theme to the document and remembers it. */
export function applyTheme(theme: Theme, doc: Document = document): void {
  doc.documentElement.dataset.theme = theme;
  writePreference(THEME_COOKIE, theme, doc);
}

/** The theme currently in effect: explicit choice first, then the operating system preference. */
export function effectiveTheme(doc: Document = document): Theme {
  const explicit = doc.documentElement.dataset.theme;
  if (isTheme(explicit)) return explicit;
  const view = doc.defaultView;
  return view?.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/**
 * Only same-site relative paths are accepted as post-login destinations, which prevents open redirects.
 */
export function safeNextPath(value: string | null | undefined, fallback = "/"): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return fallback;
  if (value.startsWith("/login") || value.startsWith("/api/")) return fallback;
  return value;
}
