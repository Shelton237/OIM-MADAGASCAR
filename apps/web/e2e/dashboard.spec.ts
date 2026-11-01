import { expect, msg, navLink, openUserMenu, test } from "./fixtures";

/** Landing dashboard and map of the demo project (R-DB-1, R-DB-7, R-NF-20): figures, language, theme. */
test.describe("Dashboard and map", () => {
  test("the default dashboard shows key figures and the map with its table view", async ({ as }) => {
    const { page } = await as("country_analyst");
    await page.goto("/");
    await expect(page.getByRole("heading", { name: msg("dash.title"), level: 1 })).toBeVisible();

    // Key figures: every card of the strip carries a number (never the "-" of a failed query).
    const strip = page.getByRole("region", { name: msg("dsb.ref.kpisAria") });
    await expect(strip).toBeVisible();
    const cards = strip.getByRole("group");
    await expect.poll(async () => cards.count(), { timeout: 20_000 }).toBeGreaterThanOrEqual(4);
    const n = await cards.count();
    for (let i = 0; i < n; i++) {
      await expect(cards.nth(i)).toContainText(/\d/, { timeout: 20_000 });
    }

    // The map card is there, and its table view lists zones with values (the figures do not depend on WebGL).
    const map = page.getByRole("region", { name: new RegExp(`^${msg("map.title", "fr", { country: "" }).trim()}`) });
    await expect(map).toBeVisible({ timeout: 20_000 });
    await map.getByRole("button", { name: msg("map.showTable") }).click();
    const table = map.getByRole("table").first();
    await expect(table).toBeVisible();
    await expect.poll(async () => table.getByRole("row").count()).toBeGreaterThan(1);
    await expect(table).toContainText(/\d/);
    await map.getByRole("button", { name: msg("map.showMap") }).click();
    await expect(map.getByRole("group", { name: new RegExp(`^${msg("map.aria", "fr", { country: "" }).trim()}`) })).toBeVisible({ timeout: 20_000 });
  });

  test("the interface switches to English and back to French from the user menu", async ({ as }) => {
    const { page } = await as("country_analyst");
    await page.goto("/fmp");
    await expect(page).toHaveTitle(new RegExp(msg("fmp.title").slice(0, 12)));
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");

    await openUserMenu(page);
    await page.getByRole("group", { name: msg("shell.language") }).getByRole("button", { name: "EN", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(navLink(page, "fms", "en")).toBeVisible();
    await expect(page.getByRole("heading", { name: msg("fmp.title", "en"), level: 1 })).toBeVisible();

    await openUserMenu(page, "en");
    await page.getByRole("group", { name: msg("shell.language", "en") }).getByRole("button", { name: "FR", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    await expect(page.getByRole("heading", { name: msg("fmp.title"), level: 1 })).toBeVisible();
  });

  test("the dark theme applies at once and survives a reload", async ({ as }) => {
    const { page } = await as("country_analyst");
    await page.goto("/");
    const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const light = await background();
    const toggle = page.getByRole("button", { name: msg("shell.theme.toggle") });
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    const dark = await background();
    expect(dark).not.toBe(light);

    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByRole("button", { name: msg("shell.theme.toggle") })).toHaveAttribute("aria-pressed", "true");
    expect(await background()).toBe(dark);
  });
});
