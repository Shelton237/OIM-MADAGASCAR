import { expect, msg, test } from "./fixtures";
import { demoProject, json, listSites, numberPattern } from "./support/api";

interface SiteKpis {
  entriesTotal: number | null;
  exitsTotal: number | null;
}
interface SurveyForm {
  formId: string;
}
interface SurveySummary {
  respondentCount: number;
}

/** "Points de suivi" (FMP) and "Enquête santé" (FMS): page, filter, and one figure checked against the API. */
test.describe("Monitoring points and health survey", () => {
  test("the monitoring point page shows the entries of the selected point as the API returns them", async ({ as }) => {
    const { page, api } = await as("country_analyst");
    const demo = await demoProject(api);
    const sites = await listSites(api, demo.id);
    expect(sites.length).toBeGreaterThanOrEqual(2);

    await page.goto("/fmp");
    await expect(page.getByRole("heading", { name: msg("fmp.title"), level: 1 })).toBeVisible();
    const picker = page.getByRole("group", { name: msg("fmp.selector.aria") });
    await expect(picker).toBeVisible();

    // Default point: the first of the list, and its "entries" figure equals the API value for the whole period.
    const first = sites[0] as { id: string; shortName: string };
    await expect(picker.getByRole("button", { name: first.shortName, exact: true })).toHaveAttribute("aria-pressed", "true");
    const firstKpis = await json<SiteKpis>(await api.get(`/api/analytics/sites/${first.id}/kpis?projectId=${demo.id}`));
    expect(firstKpis.entriesTotal).not.toBeNull();
    const entries = page.getByRole("group", { name: msg("fmp.kpi.entries") });
    await expect(entries).toContainText(numberPattern(firstKpis.entriesTotal as number), { timeout: 20_000 });

    // Filter: choosing another point updates the URL and the figure, still equal to the API value for that point.
    const second = sites[1] as { id: string; shortName: string };
    await picker.getByRole("button", { name: second.shortName, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`site=${second.id}`));
    const secondKpis = await json<SiteKpis>(await api.get(`/api/analytics/sites/${second.id}/kpis?projectId=${demo.id}`));
    expect(secondKpis.entriesTotal).not.toBeNull();
    await expect(entries).toContainText(numberPattern(secondKpis.entriesTotal as number), { timeout: 20_000 });
    expect(secondKpis.entriesTotal).not.toBe(firstKpis.entriesTotal);
  });

  test("the health survey page shows the respondent count of the API, overall and per point", async ({ as }) => {
    const { page, api } = await as("country_analyst");
    const demo = await demoProject(api);
    const forms = await json<{ items: SurveyForm[] }>(await api.get(`/api/analytics/survey?projectId=${demo.id}`));
    expect(forms.items.length).toBeGreaterThan(0);
    const formId = (forms.items[0] as SurveyForm).formId;
    const overall = await json<SurveySummary>(await api.get(`/api/analytics/survey/${encodeURIComponent(formId)}/summary?projectId=${demo.id}`));
    expect(overall.respondentCount).toBeGreaterThan(0);

    await page.goto("/fms");
    const heading = page.getByRole("heading", { name: msg("fms.title"), level: 1 });
    await expect(heading).toBeVisible();
    const subtitle = heading.locator("xpath=following-sibling::p[1]");
    await expect(subtitle).toContainText(numberPattern(overall.respondentCount), { timeout: 20_000 });

    // Filter by point: the count becomes the API value for that point and the point name joins the sub-title.
    const sites = await listSites(api, demo.id);
    const site = sites[0] as { id: string; shortName: string };
    const filter = page.getByRole("group", { name: msg("fms.filter.aria") });
    await expect(filter.getByRole("button", { name: msg("fms.filter.all"), exact: true })).toHaveAttribute("aria-pressed", "true");
    await filter.getByRole("button", { name: site.shortName, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`site=${site.id}`));
    const perSite = await json<SurveySummary>(
      await api.get(`/api/analytics/survey/${encodeURIComponent(formId)}/summary?projectId=${demo.id}&siteId=${site.id}`),
    );
    expect(perSite.respondentCount).toBeGreaterThan(0);
    expect(perSite.respondentCount).toBeLessThan(overall.respondentCount);
    await expect(subtitle).toContainText(numberPattern(perSite.respondentCount), { timeout: 20_000 });
    await expect(subtitle).toContainText(site.shortName);

    // The questions are drawn: each one is a card with its own heading and its base of respondents.
    const cards = page.getByRole("main").getByRole("heading", { level: 2 });
    await expect(cards.first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("main").getByText(new RegExp(`^${msg("fms.card.base", "fr", { count: "" }).split(":")[0]?.trim()}`)).first()).toBeVisible();
  });
});
