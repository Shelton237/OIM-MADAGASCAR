import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import { Providers } from "@/features/shell/components/Providers";
import { THEME_COOKIE, isTheme } from "@/features/shell/lib/preferences";
// Manrope and Source Serif 4 (SIL OFL 1.1), self-hosted through npm packages: no request to a font CDN (R-CT-5).
import "@fontsource-variable/manrope/wght.css";
import "@fontsource-variable/source-serif-4/wght.css";
import "@/features/shell/styles/tokens.css";
import "@/features/shell/styles/base.css";
import "@/features/shell/styles/screens.css";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("shell");
  return { title: { default: t("product"), template: `%s | ${t("product")}` } };
}

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  const stored = (await cookies()).get(THEME_COOKIE)?.value;
  // Without a stored choice no attribute is set and the CSS follows prefers-color-scheme.
  const theme = isTheme(stored) ? stored : undefined;
  return (
    <html lang={locale} data-theme={theme} suppressHydrationWarning>
      <body>
        <NextIntlClientProvider>
          <Providers>{children}</Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
