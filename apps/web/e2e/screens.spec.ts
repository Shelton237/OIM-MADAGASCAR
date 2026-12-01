import { expect, msg, test } from "./fixtures";

/**
 * Reference captures of the reorganised screens (docs/design/maquettes-20261125), taken on the demonstration data set
 * and kept in the Playwright artifact so that a review can compare them with the mock-ups. Each screen must show its
 * title: a capture of an error page would fail here.
 */
const SCREENS: { file: string; path: string; heading: RegExp }[] = [
  { file: "01-accueil", path: "/home", heading: /bienvenue sur MDP/ },
  { file: "02-projets", path: "/projects", heading: /^Projets$/ },
  { file: "03-tableau-de-bord", path: "/", heading: /Tableau de bord/ },
  { file: "04-carte", path: "/map", heading: /^Carte de mobilité interactive$/ },
  { file: "05-flux-analyses", path: "/flows", heading: /./ },
  { file: "05b-points-de-suivi", path: "/fmp", heading: /./ },
  { file: "06-donnees", path: "/collection", heading: /^Données et collecte$/ },
  { file: "07-administration", path: "/admin", heading: /^Administration$/ },
  { file: "08-seuils", path: "/admin/thresholds", heading: /Seuils/ },
  { file: "09-utilisateurs", path: "/admin/users", heading: /Utilisateurs/ },
];

test.describe("Reference captures", () => {
  test("captures the reorganised screens as an administrator", async ({ as }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = await as("administrator");
    await page.setViewportSize({ width: 1440, height: 900 });
    // Work on the demonstration project that has rounds, chosen from the API and not by its name.
    await page.goto("/");
    const projects = (await (await page.request.get("/api/core/projects")).json()) as { items: { id: string }[] };
    let projectId: string | null = null;
    let roundId: string | null = null;
    let roundDates: { from: string; to: string } | null = null;
    for (const p of projects.items) {
      const periods = (await (await page.request.get(`/api/core/periods?projectId=${p.id}`)).json()) as { items?: { id: string; from?: string; to?: string }[] };
      if (periods.items && periods.items.length > 0) {
        projectId = p.id;
        roundId = periods.items[0]?.id ?? null;
        const first = periods.items[0];
        if (first?.from && first.to) roundDates = { from: first.from, to: first.to };
        break;
      }
    }
    expect(projectId, "the demonstration data set has a project with rounds").not.toBeNull();
    const selects = page.locator("#context-panel select");
    await selects.first().selectOption(projectId as string);

    for (const screen of SCREENS) {
      await page.goto(screen.path);
      await expect(page.getByRole("heading", { level: 1, name: screen.heading }).first()).toBeAttached({ timeout: 30_000 });
      // Let the queries of the page settle; a screen that keeps polling is captured after the same delay.
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
      await page.waitForTimeout(1500);
      const path = testInfo.outputPath(`${screen.file}.png`);
      await page.screenshot({ path, fullPage: true });
      await testInfo.attach(screen.file, { path, contentType: "image/png" });
    }

    // Blocks moved from the default dashboard stay reachable on the detailed screens.
    await page.goto("/collection");
    await expect(page.getByRole("region", { name: msg("dsb.ref.quality.title") })).toBeVisible({ timeout: 30_000 });

    // Data screen: the submissions received for the project are listed, one opens on its reception detail, and the
    // forms of the project sit in the second tab.
    const submissions = page.getByRole("table", { name: msg("data.subs.caption") });
    await expect(submissions.locator("tbody tr").first()).toBeVisible({ timeout: 30_000 });
    await submissions.locator(".data-view").first().click();
    const detail = page.getByRole("dialog");
    await expect(detail.getByText(msg("data.subs.detail.note"))).toBeVisible();
    await detail.getByRole("button", { name: msg("common.close") }).click();
    await page.getByRole("tab", { name: msg("data.tabs.forms") }).click();
    await expect(page.getByRole("heading", { name: msg("data.forms.title") })).toBeVisible();

    // Forms screen: the form in focus shows where its data are used, from the stored configuration.
    await page.goto("/admin/forms");
    await expect(page.getByRole("heading", { level: 1, name: msg("adm.forms.title") })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(".kobo-list-item").first()).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
    await page.waitForTimeout(1000);
    // The demonstration forms are left unattached on purpose (an attached form would be caught up from KoBo), so the
    // usage of their data is checked on the route the tab reads: real indicators, the fields they read, their views.
    const forms = (await (await page.request.get("/api/ingestion/forms")).json()) as { items: { assetUid: string }[] };
    let read = 0;
    let shown = 0;
    for (const f of forms.items) {
      const res = await page.request.get(`/api/analytics/form-usage?projectId=${projectId}&formId=${encodeURIComponent(f.assetUid)}`);
      expect(res.status(), `usage of ${f.assetUid}`).toBe(200);
      const usage = (await res.json()) as { indicators: { formOnly: boolean; fields: string[]; views: { dashboards: unknown[]; map: boolean; sitePages: string[]; thresholds: number } }[] };
      read += usage.indicators.filter((i) => i.formOnly && i.fields.length > 0).length;
      shown += usage.indicators.filter((i) => i.views.dashboards.length > 0 || i.views.map || i.views.sitePages.length > 0 || i.views.thresholds > 0).length;
    }
    expect(read, "indicators restricted to a form and reading at least one of its fields").toBeGreaterThan(0);
    expect(shown, "indicators shown in at least one view").toBeGreaterThan(0);
    // Flows and analyses: totals, weekly chart and one row per monitoring point, from the demonstration data.
    await page.goto("/flows");
    await expect(page.getByRole("heading", { level: 1, name: msg("flows.title") })).toBeVisible({ timeout: 30_000 });
    const points = page.getByRole("table", { name: msg("flows.sites.caption") });
    await expect(points.locator("tbody tr").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator(".flows-tiles .num").first()).toBeVisible();
    // Reports: filter bar, sections, preview of the first section, preparation and distribution of the mock-up.
    await page.goto("/reports");
    await expect(page.getByRole("heading", { level: 1, name: msg("rep.title") })).toBeVisible({ timeout: 30_000 });
    const reportBar = page.getByRole("group", { name: msg("rep.params.title") });
    await reportBar.getByLabel(msg("rep.params.round")).selectOption(roundId as string);
    await expect(page.locator(".rep-page").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("region", { name: msg("rep.prep.title") })).toBeVisible();
    await expect(page.getByRole("region", { name: msg("rep.diffusion.title"), exact: true })).toBeVisible();
    await expect(page.getByRole("list", { name: msg("rep.sections.title") }).getByRole("listitem").first()).toBeVisible();
    // The preview has loaded: it states the data basis of its figures.
    await expect(page.locator(".rep-basis").first()).toBeVisible({ timeout: 60_000 });
    // Validation: batches on the left, the batch in focus on the right with its actions at the foot.
    await page.goto("/validation");
    await expect(page.getByRole("heading", { level: 1, name: msg("val.title") })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("table", { name: msg("val.list.caption") }).locator("tbody tr").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("group", { name: msg("val.actions.aria") })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("link", { name: msg("val.toReports") })).toBeVisible();
    // The batch of the demonstration names the forms its records come from, and the list can be searched.
    await expect(page.locator(".val-facts").getByText(msg("val.detail.sources"))).toBeVisible();
    await expect(page.getByLabel(msg("val.search.label"))).toBeVisible();
    await page.goto("/fmp");
    await expect(page.getByRole("heading", { name: msg("dsb.ref.summary.movedTitle") })).toBeVisible({ timeout: 30_000 });
    await page.goto("/");
    await expect(page.getByRole("navigation", { name: msg("dsb.ref.summary.title") })).toBeVisible({ timeout: 30_000 });

    // Period of the map screen: with two dates the map stops at the second one (date shown beside the play button).
    expect(roundDates, "the first round of the demonstration project has both dates").not.toBeNull();
    const day = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
    const from = (roundDates as { from: string; to: string }).from;
    // Two weeks from the start of the round: a window shorter than the data, whatever the length of the round.
    const to = new Date(Date.parse(`${from}T00:00:00Z`) + 13 * 86_400_000).toISOString().slice(0, 10);
    await page.goto("/map");
    const legend = page.getByRole("group", { name: msg("mapPage.period.legend") });
    const readout = page.locator(".map-timeline-current");
    await expect(legend).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(msg("mapPage.period.none"))).toBeVisible();
    // The map is loaded and stands on its last day, which is later than the window about to be set.
    await expect(readout).toBeVisible({ timeout: 30_000 });
    await expect(readout).not.toHaveText(day(to));
    await legend.getByLabel(msg("mapPage.period.from"), { exact: true }).fill(from);
    await expect(page.getByText(msg("mapPage.period.partial"))).toBeVisible();
    await legend.getByLabel(msg("mapPage.period.to"), { exact: true }).fill(to);
    await expect(page.getByText(msg("mapPage.period.applied"))).toBeVisible();
    await expect(readout).toHaveText(day(to), { timeout: 30_000 });
    await legend.getByRole("button", { name: msg("mapPage.period.reset") }).click();
    await expect(page.getByText(msg("mapPage.period.none"))).toBeVisible();
    await expect(readout).not.toHaveText(day(to), { timeout: 30_000 });

    // View of a monitoring point on the map: the site filter opens its detail and limits the flows to it.
    await page.goto("/map");
    const site = page.getByLabel(msg("map.siteFilter.label"), { exact: true });
    await expect(site).toBeVisible({ timeout: 30_000 });
    await site.selectOption({ index: 1 });
    await expect(page.getByText(msg("map.panel.point.top"))).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    const point = testInfo.outputPath("04b-carte-point.png");
    await page.screenshot({ path: point, fullPage: true });
    await testInfo.attach("04b-carte-point", { path: point, contentType: "image/png" });

    // Dashboard limited to one round: the figures must follow the round in focus.
    await page.goto("/");
    await selects.nth(1).selectOption(roundId as string);
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
    const scoped = testInfo.outputPath("03b-tableau-de-bord-round.png");
    await page.screenshot({ path: scoped, fullPage: true });
    await testInfo.attach("03b-tableau-de-bord-round", { path: scoped, contentType: "image/png" });

    // Project sheet of the first project of the list.
    await page.goto("/projects");
    await page.getByRole("table").getByRole("link").first().click();
    await expect(page.getByRole("heading", { level: 2, name: "Cycles de collecte (rounds)" })).toBeVisible({ timeout: 30_000 });
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
    await page.waitForTimeout(1000);
    const sheet = testInfo.outputPath("10-fiche-projet.png");
    await page.screenshot({ path: sheet, fullPage: true });
    await testInfo.attach("10-fiche-projet", { path: sheet, contentType: "image/png" });
  });
});
