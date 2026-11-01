import { request } from "@playwright/test";
import { expect, msg, test } from "./fixtures";
import { DEMO_PROJECT_CODE, demoProject, json, listDatasets, listProjects } from "./support/api";

/** Project and state isolation: a member of one project never sees the batches of another (R-NF-11, SRS 6.2). */
test.describe("Isolation between projects", () => {
  test("the demo analyst only sees the demo project and its batches", async ({ as }) => {
    const analyst = await as("country_analyst");
    const projects = await listProjects(analyst.api);
    expect(projects.map((p) => p.code)).toEqual([DEMO_PROJECT_CODE]);
    const demo = projects[0] as { id: string };
    const lots = await listDatasets(analyst.api, demo.id);
    expect(lots.length).toBeGreaterThan(0);
    expect(lots.every((l) => l.projectId === demo.id)).toBe(true);
  });

  test("an analyst of another project gets nothing from the demo project, in the API and on screen", async ({ as, browser, baseURL, otherProjectAnalyst }) => {
    test.skip(!otherProjectAnalyst, "development seed not available (DEV_ANALYST_* missing): run pnpm db:seed");
    const demoAnalyst = await as("country_analyst");
    const demo = await demoProject(demoAnalyst.api);
    const [someLot] = await listDatasets(demoAnalyst.api, demo.id);
    expect(someLot).toBeTruthy();

    const api = await request.newContext({ baseURL });
    const login = await api.post("/api/core/auth/login", { data: otherProjectAnalyst });
    expect(login.status()).toBe(200);
    const context = await browser.newContext({ storageState: await api.storageState() });
    const page = await context.newPage();
    try {
      // API: the demo project is absent from the list, its batches are not listed, a direct read answers 404 (not 403:
      // the existence of the batch is not disclosed), and a transition is refused the same way.
      const projects = await listProjects(api);
      expect(projects.map((p) => p.code)).not.toContain(DEMO_PROJECT_CODE);
      const listed = await json<{ items: unknown[]; total: number }>(await api.get(`/api/core/datasets?projectId=${demo.id}&limit=50&offset=0`));
      expect(listed.total).toBe(0);
      expect(listed.items).toEqual([]);
      const detail = await api.get(`/api/core/datasets/${(someLot as { id: string }).id}`);
      expect(detail.status()).toBe(404);
      const transition = await api.post(`/api/core/datasets/${(someLot as { id: string }).id}/transitions`, { data: { to: "under_review" } });
      expect(transition.status()).toBe(404);
      const summary = await api.get(`/api/analytics/site-summary?projectId=${demo.id}`);
      expect([403, 404]).toContain(summary.status());

      // Screen: the project selector of the context bar does not offer the demo project and the validation list holds none of its batches.
      await page.goto("/validation");
      await expect(page.getByRole("heading", { name: msg("val.title"), level: 1 })).toBeVisible();
      const projectSelect = page.getByRole("group", { name: msg("shell.context") }).getByLabel(msg("shell.project"));
      await expect(projectSelect).toBeVisible();
      const options = await projectSelect.locator("option").allTextContents();
      expect(options.some((o) => o === demo.name)).toBe(false);
      await expect(page.getByRole("cell", { name: (someLot as { code: string }).code, exact: true })).toHaveCount(0);
    } finally {
      await context.close();
      await api.dispose();
    }
  });

  test("the project manager does not see provisional batches, the analyst does", async ({ as }) => {
    const analyst = await as("country_analyst");
    const manager = await as("project_manager");
    const demo = await demoProject(analyst.api);
    const provisionalForAnalyst = await listDatasets(analyst.api, demo.id, "provisional");
    const provisionalForManager = await listDatasets(manager.api, demo.id, "provisional");
    expect(provisionalForAnalyst.length).toBeGreaterThan(0);
    expect(provisionalForManager).toEqual([]);
    const published = await listDatasets(manager.api, demo.id, "published");
    expect(published.length).toBeGreaterThan(0);
  });
});
