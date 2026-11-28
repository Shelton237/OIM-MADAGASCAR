import { test as base, expect, request, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { loadDemoAccounts, loadOtherProjectAnalyst, storageStatePath, type Credentials, type DemoRole } from "./support/accounts";
import { msg } from "./support/messages";

export { expect, msg };
export type { DemoRole };

/** A signed-in browser page and an API context sharing the same session, for one demonstration role. */
export interface Session {
  role: DemoRole;
  page: Page;
  context: BrowserContext;
  api: APIRequestContext;
  close(): Promise<void>;
}

type Fixtures = {
  /** Opens a session for a role from the storage state written by global.setup.ts. */
  as: (role: DemoRole) => Promise<Session>;
  /** Demo accounts (e-mail and password), for the sign-in scenarios that type credentials. */
  accounts: Record<DemoRole, Credentials>;
  /** Analyst of another project, or null when the development seed was not run. */
  otherProjectAnalyst: Credentials | null;
};

async function openSession(browser: Browser, baseURL: string, testDir: string, role: DemoRole): Promise<Session> {
  const storageState = storageStatePath(testDir, role);
  const context = await browser.newContext({ storageState });
  const page = await context.newPage();
  const api = await request.newContext({ baseURL, storageState });
  return {
    role,
    page,
    context,
    api,
    close: async () => {
      await api.dispose();
      await context.close();
    },
  };
}

export const test = base.extend<Fixtures>({
  as: async ({ browser, baseURL }, use, testInfo) => {
    const opened: Session[] = [];
    await use(async (role) => {
      const session = await openSession(browser, baseURL as string, testInfo.config.rootDir, role);
      opened.push(session);
      return session;
    });
    for (const s of opened) await s.close();
  },
  // eslint-disable-next-line no-empty-pattern
  accounts: async ({}, use, testInfo) => {
    await use(loadDemoAccounts(testInfo.config.rootDir));
  },
  // eslint-disable-next-line no-empty-pattern
  otherProjectAnalyst: async ({}, use, testInfo) => {
    await use(loadOtherProjectAnalyst(testInfo.config.rootDir));
  },
});

/** Signs in through the form, like a user would. Resolves once the shell (main navigation) is displayed. */
export async function signInThroughForm(page: Page, credentials: Credentials): Promise<void> {
  await page.goto("/login");
  await page.getByLabel(msg("auth.login.email")).fill(credentials.email);
  await page.getByLabel(msg("auth.login.password"), { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: msg("auth.login.submit") }).click();
  await expect(page.getByRole("navigation", { name: msg("shell.nav.label") }).first()).toBeVisible();
}

/** Main navigation link, by its accessible name (the FR label of the message files). */
export function navLink(page: Page, key: "dashboard" | "fmp" | "fms" | "validation" | "reports" | "admin", locale: "fr" | "en" = "fr") {
  // The side navigation is the first landmark with that name; the bottom bar (phones) repeats the entries. Monitoring
  // points and health survey share the entry "Flux et analyses".
  const side = key === "fmp" || key === "fms" ? "flows" : key;
  return page.getByRole("navigation", { name: msg("shell.nav.label", locale) }).first().getByRole("link", { name: new RegExp(`^${msg(`shell.nav.side.${side}`, locale)}`) });
}

/** Opens the user menu of the top bar (language switch, sign out); leaves it open if it already is. */
export async function openUserMenu(page: Page, locale: "fr" | "en" = "fr"): Promise<void> {
  const button = page.getByRole("button", { name: msg("shell.userMenu", locale) });
  await expect(button).toBeVisible();
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
}
