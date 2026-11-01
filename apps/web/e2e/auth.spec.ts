import { request } from "@playwright/test";
import { expect, msg, openUserMenu, signInThroughForm, test } from "./fixtures";

/** Sign-in, sign-out, refusals (R-AC-1, R-AC-4, R-AC-5, R-NF-11). */
test.describe("Authentication", () => {
  test("anonymous visitors are sent to the sign-in page and the API answers 401", async ({ page, request: anonymous }) => {
    await page.goto("/validation");
    await expect(page).toHaveURL(/\/login\?next=%2Fvalidation$/);
    await expect(page.getByRole("heading", { name: msg("auth.login.title"), level: 1 })).toBeVisible();

    await page.goto("/");
    await expect(page).toHaveURL(/\/login$/);

    const me = await anonymous.get("/api/core/auth/me");
    expect(me.status()).toBe(401);
    const body = (await me.json()) as { error: { code: string } };
    expect(body.error.code).toBe("unauthenticated");

    const datasets = await anonymous.get("/api/core/datasets?limit=5&offset=0");
    expect(datasets.status()).toBe(401);
  });

  test("a wrong password is refused with one generic message", async ({ page, accounts }) => {
    await page.goto("/login");
    await page.getByLabel(msg("auth.login.email")).fill(accounts.country_analyst.email);
    await page.getByLabel(msg("auth.login.password"), { exact: true }).fill("not-the-password-0");
    await page.getByRole("button", { name: msg("auth.login.submit") }).click();
    await expect(page.getByRole("alert").filter({ hasText: msg("auth.login.errors.invalid") })).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
  });

  test("a user signs in, sees the shell, and signs out from the user menu", async ({ page, accounts }) => {
    await signInThroughForm(page, accounts.country_analyst);
    await expect(page).toHaveURL(/\/$/);
    // The role shown in the context bar comes from the session, never from the browser.
    await expect(page.getByText(msg("adm.role.analyst"), { exact: true }).first()).toBeVisible();

    await openUserMenu(page);
    await page.getByRole("button", { name: msg("shell.signOut") }).click();
    await expect(page).toHaveURL(/\/login\?reason=signed_out$/);
    await expect(page.getByRole("status").filter({ hasText: msg("auth.login.reasons.signedOut") })).toBeVisible();

    // The cookie is gone: a protected page is refused again.
    await page.goto("/fmp");
    await expect(page).toHaveURL(/\/login\?next=%2Ffmp$/);
  });

  test("a session revoked on the server is treated as expired on the next page", async ({ browser, baseURL, accounts }) => {
    // Fresh session so that the shared storage states of the other scenarios stay valid.
    const api = await request.newContext({ baseURL });
    const login = await api.post("/api/core/auth/login", { data: accounts.hq_reviewer });
    expect(login.status()).toBe(200);
    const state = await api.storageState();
    const context = await browser.newContext({ storageState: state });
    const page = await context.newPage();
    try {
      await page.goto("/validation");
      await expect(page.getByRole("heading", { name: msg("val.title"), level: 1 })).toBeVisible();

      // Server-side revocation (sign-out from another device, idle or absolute timeout): the browser still holds the cookie.
      const logout = await api.post("/api/core/auth/logout");
      expect(logout.status()).toBe(200);

      // Two guards can answer: the server redirect of the next page, or the client watcher of the open screen as soon as
      // an API call answers 401 (which may abort the navigation in flight). Either way the user lands on the expired notice.
      await page.goto("/fmp").catch((error: Error) => {
        if (!/ERR_ABORTED/.test(error.message)) throw error;
      });
      await expect(page).toHaveURL(/\/login\?reason=expired(&next=%2F(fmp|validation))?$/);
      await expect(page.getByRole("status").filter({ hasText: msg("auth.login.reasons.expired") })).toBeVisible();
    } finally {
      await context.close();
      await api.dispose();
    }
  });
});
