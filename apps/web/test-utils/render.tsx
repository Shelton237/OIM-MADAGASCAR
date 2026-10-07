import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import { SessionProvider } from "@/features/shell/auth/SessionProvider";
import type { ClientUser } from "@/features/shell/types";

import { ToastProvider } from "@/features/shell/ui/Toast";
import en from "@/messages/en.json";
import fr from "@/messages/fr.json";

export { ADMIN, ANALYST } from "./users";

export interface RenderOptions {
  locale?: "fr" | "en";
  user?: ClientUser | null;
}

/** Renders with the providers the application root supplies (messages, query client, toasts, optional session). */
export function renderWithProviders(ui: ReactElement, { locale = "fr", user = null }: RenderOptions = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const tree = (
    <NextIntlClientProvider locale={locale} messages={locale === "fr" ? fr : en} timeZone="UTC">
      <QueryClientProvider client={client}>
        <ToastProvider>
          {user ? (
            <SessionProvider user={user} expiresAt={new Date(Date.now() + 3_600_000).toISOString()}>
              {ui}
            </SessionProvider>
          ) : (
            ui
          )}
        </ToastProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>
  );
  return { client, ...render(tree) };
}
