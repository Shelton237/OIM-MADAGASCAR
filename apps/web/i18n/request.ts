import { cookies } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { getMessages } from "@/messages";
import { DEFAULT_LOCALE, LOCALE_COOKIE, isLocale, type Locale } from "@/features/shell/lib/preferences";

function defaultLocale(): Locale {
  const configured = process.env.DEFAULT_LOCALE;
  return isLocale(configured) ? configured : DEFAULT_LOCALE;
}

/** Locale comes from the user's cookie (set at login from the user record), then from DEFAULT_LOCALE. */
export default getRequestConfig(async () => {
  const stored = (await cookies()).get(LOCALE_COOKIE)?.value;
  const locale = isLocale(stored) ? stored : defaultLocale();
  return {
    locale,
    messages: getMessages(locale),
    // Display time zone fixed by the design system; storage stays in UTC.
    timeZone: "Indian/Antananarivo",
  };
});
