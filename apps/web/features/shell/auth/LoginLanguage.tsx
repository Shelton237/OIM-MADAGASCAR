"use client";

import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { LOCALE_COOKIE, LOCALES, writePreference, type Locale } from "../lib/preferences";
import { GlobeIcon } from "./LoginIcons";

/** FR / EN switch of the sign-in page. Same behaviour as the application switch: a cookie, then a refresh. */
export function LoginLanguage() {
  const t = useTranslations("shell");
  const current = useLocale();
  const router = useRouter();

  function choose(locale: Locale) {
    if (locale === current) return;
    writePreference(LOCALE_COOKIE, locale);
    router.refresh();
  }

  return (
    <div role="group" aria-label={t("language")} className="lg-lang">
      <GlobeIcon className="lg-lang-globe" />
      {LOCALES.map((locale) => (
        <button key={locale} type="button" className="lg-lang-btn" aria-pressed={current === locale} lang={locale} onClick={() => choose(locale)}>
          {locale.toUpperCase()}
        </button>
      ))}
    </div>
  );
}
