import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import { ProjectContextProvider } from "@/features/shell/context/ProjectContext";
import { SessionProvider } from "@/features/shell/auth/SessionProvider";
import type { ClientUser } from "@/features/shell/types";

import { ToastProvider } from "@/features/shell/ui/Toast";
import { getMessages } from "@/messages";

export { ADMIN, ANALYST } from "./users";

export interface RenderOptions {
  locale?: "fr" | "en";
  user?: ClientUser | null;
  /** Wrap in the project/round context (needs GET /api/core/projects to be mocked). */
  withContext?: boolean;
}

/** Renders with the providers the application root supplies (messages, query client, toasts, optional session). */
export function renderWithProviders(ui: ReactElement, { locale = "fr", user = null, withContext = false }: RenderOptions = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const tree = (
    <NextIntlClientProvider locale={locale} messages={getMessages(locale)} timeZone="UTC">
      <QueryClientProvider client={client}>
        <ToastProvider>
          {user ? (
            <SessionProvider user={user} expiresAt={new Date(Date.now() + 3_600_000).toISOString()}>
              {withContext ? <ProjectContextProvider>{ui}</ProjectContextProvider> : ui}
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
