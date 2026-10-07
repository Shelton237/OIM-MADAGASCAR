import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { cookies } from "next/headers";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getTranslations } from "next-intl/server";
import { Providers } from "@/features/shell/components/Providers";
import { THEME_COOKIE, isTheme } from "@/features/shell/lib/preferences";
import "@/features/shell/styles/tokens.css";
import "@/features/shell/styles/base.css";
import "@/features/shell/styles/screens.css";

// Noto Sans (SIL OFL), self-hosted: no request to a font CDN at runtime (R-CT-5).
const notoSans = localFont({
  src: [
    { path: "../features/shell/fonts/noto-sans-latin-ext-wght-normal.woff2", weight: "100 900", style: "normal" },
    { path: "../features/shell/fonts/noto-sans-latin-wght-normal.woff2", weight: "100 900", style: "normal" },
  ],
  variable: "--font-noto-sans",
  display: "swap",
  fallback: ["Arial", "Verdana", "sans-serif"],
});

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
    <html lang={locale} data-theme={theme} className={notoSans.variable} suppressHydrationWarning>
      <body>
        <NextIntlClientProvider>
          <Providers>{children}</Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
