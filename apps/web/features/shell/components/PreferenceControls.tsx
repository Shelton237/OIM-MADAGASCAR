"use client";

import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import {
  LOCALE_COOKIE,
  LOCALES,
  applyTheme,
  effectiveTheme,
  writePreference,
  type Locale,
  type Theme,
} from "../lib/preferences";
import { MoonIcon, SunIcon } from "./Icons";

/**
 * FR / EN switch. The choice is stored in a cookie (so the server renders the right language at once)
 * and, when a callback is given, persisted on the user record.
 */
export function LocaleSwitcher({ onPersist }: { onPersist?: (locale: Locale) => void }) {
  const t = useTranslations("shell");
  const current = useLocale();
  const router = useRouter();

  function choose(locale: Locale) {
    if (locale === current) return;
    writePreference(LOCALE_COOKIE, locale);
    onPersist?.(locale);
    router.refresh();
  }

  return (
    <div role="group" aria-label={t("language")} className="shell-actions">
      {LOCALES.map((locale) => (
        <button
          key={locale}
          type="button"
          className="shell-topbtn"
          aria-pressed={current === locale}
          lang={locale}
          onClick={() => choose(locale)}
        >
          {locale.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

/** Light / dark switch. The default follows the operating system until the user chooses. */
export function ThemeToggle() {
  const t = useTranslations("shell");
  const [theme, setTheme] = useState<Theme>("light");
  // Read after mount so the server and first client render agree.
  useEffect(() => setTheme(effectiveTheme()), []);

  function toggle() {
    const next = effectiveTheme() === "dark" ? "light" : "dark";
    applyTheme(next);
    setTheme(next);
  }

  return (
    <button type="button" className="shell-topbtn shell-iconbtn" onClick={toggle} aria-pressed={theme === "dark"} aria-label={t("theme.toggle")}>
      {theme === "dark" ? <SunIcon /> : <MoonIcon />}
      <span className="sr-only">{theme === "dark" ? t("theme.dark") : t("theme.light")}</span>
    </button>
  );
}
