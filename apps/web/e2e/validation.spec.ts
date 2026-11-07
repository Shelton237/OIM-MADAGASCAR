import type { Page } from "@playwright/test";
import { expect, msg, test, type DemoRole } from "./fixtures";
import { demoProject, listDatasets, type DatasetItem } from "./support/api";

/**
 * Validation workflow (R-VW-1..6). The demo project runs the two-level circuit (the mission submits, headquarters
 * validates, the project manager publishes); the three-level circuit (mission, headquarters, regional DTM team,
 * publication) is exercised by switching the project to it for one scenario and restoring its configuration after.
 * Each scenario moves one real batch of the demo data set; the tests run one after the other.
 */
async function openLot(page: Page, lot: DatasetItem) {
  await page.goto(`/validation?lot=${lot.id}`);
  const detail = page.getByRole("article", { name: lot.code });
  await expect(detail).toBeVisible();
  return detail;
}

function stateLabel(state: "provisional" | "under_review" | "validated" | "published"): string {
  const key = state === "under_review" ? "underReview" : state;
  return msg(`state.${key}`);
}

type Rule = { from: string; to: string; roles: string[]; requireReason: boolean };
/** Default three-level transitions (packages/shared/src/workflow.ts), with the demo administrator acting as the regional team. */
const THREE_LEVELS: Rule[] = [
  { from: "ingested", to: "provisional", roles: ["country_analyst"], requireReason: false },
  { from: "provisional", to: "under_review", roles: ["country_analyst"], requireReason: false },
  { from: "under_review", to: "regional_review", roles: ["country_analyst", "hq_reviewer"], requireReason: false },
  { from: "under_review", to: "rejected", roles: ["country_analyst", "hq_reviewer"], requireReason: true },
  { from: "regional_review", to: "validated", roles: ["regional_reviewer", "administrator"], requireReason: false },
  { from: "regional_review", to: "rejected", roles: ["regional_reviewer", "administrator"], requireReason: true },
  { from: "rejected", to: "provisional", roles: ["country_analyst"], requireReason: false },
  { from: "validated", to: "published", roles: ["project_manager"], requireReason: false },
  { from: "validated", to: "under_review", roles: ["country_analyst", "hq_reviewer", "regional_reviewer", "project_manager"], requireReason: true },
  { from: "published", to: "under_review", roles: ["country_analyst", "hq_reviewer", "regional_reviewer", "project_manager"], requireReason: true },
];

test.describe.configure({ mode: "serial" });

test.describe("Validation workflow", () => {
  test("submit, comment, validate and publish a batch with the right roles; forbidden moves are refused", async ({ as }) => {
    test.setTimeout(180_000);
    const analyst = await as("country_analyst");
    const demo = await demoProject(analyst.api);

    // Pick a batch the mission can still submit; after several local runs, fall back to one already under review.
    let lot: DatasetItem | undefined = (await listDatasets(analyst.api, demo.id, "provisional"))[0];
    let needsSubmit = true;
    if (!lot) {
      lot = (await listDatasets(analyst.api, demo.id, "under_review"))[0];
      needsSubmit = false;
    }
    test.skip(!lot, "no provisional or under-review batch left in the demo project: run DEMO_SEED=1 pnpm db:seed-demo -- --reset, then the seed again");
    const batch = lot as DatasetItem;

    await test.step("the country analyst submits the batch to headquarters", async () => {
      const detail = await openLot(analyst.page, batch);
      if (needsSubmit) {
        await expect(detail).toContainText(stateLabel("provisional"));
        const actions = detail.getByRole("group", { name: msg("val.actions.aria") });
        // The screen offers only what the server allows: no validation button for the mission.
        await expect(actions.getByRole("button", { name: msg("val.action.validate") })).toHaveCount(0);
        await actions.getByRole("button", { name: msg("val.action.submit") }).click();
        await expect(analyst.page.getByText(msg("val.toast.submitted"))).toBeVisible();
      }
      await expect(detail).toContainText(stateLabel("under_review"));
    });

    const note = `Recette E2E ${new Date().toISOString()}`;
    await test.step("the analyst leaves a comment on the batch", async () => {
      const detail = analyst.page.getByRole("article", { name: batch.code });
      await detail.getByRole("tab", { name: msg("val.tab.exchanges") }).click();
      await detail.getByLabel(msg("val.comment.aria"), { exact: true }).fill(note);
      await detail.getByRole("button", { name: msg("val.comment.send") }).click();
      await expect(analyst.page.getByText(msg("val.comment.toast.sent"))).toBeVisible();
      await expect(detail.getByText(note)).toBeVisible();
    });

    await test.step("forbidden and invalid transitions are refused by the server", async () => {
      const asAnalyst = await analyst.api.post(`/api/core/datasets/${batch.id}/transitions`, { data: { to: "validated" } });
      expect(asAnalyst.status()).toBe(403);
      expect(((await asAnalyst.json()) as { error: { code: string } }).error.code).toBe("forbidden");

      const reviewer = await as("hq_reviewer");
      const skipAhead = await reviewer.api.post(`/api/core/datasets/${batch.id}/transitions`, { data: { to: "published" } });
      expect(skipAhead.status()).toBe(409);
      expect(((await skipAhead.json()) as { error: { code: string } }).error.code).toBe("invalid_transition");

      const manager = await as("project_manager");
      // The manager does not even see a batch under review (SRS 6.2 visibility): 404, nothing disclosed.
      const asManager = await manager.api.post(`/api/core/datasets/${batch.id}/transitions`, { data: { to: "validated" } });
      expect(asManager.status()).toBe(404);
    });

    await test.step("the headquarters reviewer validates the batch", async () => {
      const reviewer = await as("hq_reviewer");
      const detail = await openLot(reviewer.page, batch);
      await expect(detail).toContainText(stateLabel("under_review"));
      await expect(detail.getByText(note)).toBeVisible();
      await detail.getByRole("group", { name: msg("val.actions.aria") }).getByRole("button", { name: msg("val.action.validate") }).click();
      const dialog = reviewer.page.getByRole("dialog", { name: msg("val.dialog.validate.title", "fr", { id: batch.code }) });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: msg("val.action.validate") }).click();
      await expect(reviewer.page.getByText(msg("val.toast.validated"))).toBeVisible();
      await expect(detail).toContainText(stateLabel("validated"));
    });

    await test.step("the project manager publishes the batch", async () => {
      const manager = await as("project_manager");
      const detail = await openLot(manager.page, batch);
      await expect(detail).toContainText(stateLabel("validated"));
      await detail.getByRole("group", { name: msg("val.actions.aria") }).getByRole("button", { name: msg("val.action.publish"), exact: true }).click();
      const dialog = manager.page.getByRole("dialog", { name: msg("val.dialog.publish.title", "fr", { id: batch.code }) });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: msg("val.action.publish"), exact: true }).click();
      await expect(manager.page.getByText(msg("val.toast.published"))).toBeVisible();
      await expect(detail).toContainText(stateLabel("published"));

      // History (append-only audit log): the transitions just made are listed with their actors.
      await detail.getByRole("tab", { name: msg("val.tab.history") }).click();
      const history = detail.getByRole("list", { name: msg("val.history.aria") });
      await expect(history).toBeVisible();
      await expect(history.getByRole("listitem").filter({ hasText: `→ ${stateLabel("published")}` })).toHaveCount(1);
      await expect(history.getByRole("listitem").filter({ hasText: `→ ${stateLabel("validated")}` })).toHaveCount(1);
      if (needsSubmit) await expect(history.getByRole("listitem").filter({ hasText: `→ ${stateLabel("under_review")}` })).toHaveCount(1);
    });
  });

  test("three-level circuit: mission, headquarters, regional team, then publication (R-VW-3)", async ({ as }) => {
    test.setTimeout(180_000);
    const admin = await as("administrator");
    const analyst = await as("country_analyst");
    const demo = await demoProject(analyst.api);
    const lot = (await listDatasets(analyst.api, demo.id, "provisional"))[0];
    test.skip(!lot, "no provisional batch left in the demo project: reset and seed the demo again (docs/qa/recette-e2e.md)");
    const batch = lot as DatasetItem;

    const previous = (await (await admin.api.get(`/api/core/projects/${demo.id}/workflow`)).json()) as Record<string, unknown>;
    const restore = {
      levels: previous.levels,
      transitions: previous.transitions,
      exportableStates: previous.exportableStates,
      blockOnOpenThreads: previous.blockOnOpenThreads,
      fourEyes: previous.fourEyes,
      regional: previous.regional,
      reports: previous.reports,
    };
    const switched = await admin.api.put(`/api/core/projects/${demo.id}/workflow`, {
      data: { ...restore, levels: 3, transitions: THREE_LEVELS, fourEyes: false, regional: { mode: "in_platform" } },
    });
    expect(switched.status()).toBe(200);
    try {
      await test.step("the mission submits the batch", async () => {
        const detail = await openLot(analyst.page, batch);
        await detail.getByRole("group", { name: msg("val.actions.aria") }).getByRole("button", { name: msg("val.action.submit") }).click();
        await expect(analyst.page.getByText(msg("val.toast.submitted"))).toBeVisible();
        await expect(detail).toContainText(stateLabel("under_review"));
      });

      await test.step("headquarters forwards it to the regional team and can no longer validate it alone", async () => {
        const reviewer = await as("hq_reviewer");
        const direct = await reviewer.api.post(`/api/core/datasets/${batch.id}/transitions`, { data: { to: "validated" } });
        expect(direct.status()).toBe(409);
        const detail = await openLot(reviewer.page, batch);
        const actions = detail.getByRole("group", { name: msg("val.actions.aria") });
        await expect(actions.getByRole("button", { name: msg("val.action.validate") })).toHaveCount(0);
        await actions.getByRole("button", { name: msg("val.action.forward") }).click();
        const dialog = reviewer.page.getByRole("dialog", { name: msg("val.dialog.forward.title", "fr", { id: batch.code }) });
        await expect(dialog).toBeVisible();
        await dialog.getByRole("button", { name: msg("val.action.forward") }).click();
        await expect(reviewer.page.getByText(msg("val.toast.forwarded"))).toBeVisible();
        await expect(detail).toContainText(msg("state.regionalReview"));
      });

      await test.step("the regional team validates; nobody else may", async () => {
        const reviewer = await as("hq_reviewer");
        const notRegional = await reviewer.api.post(`/api/core/datasets/${batch.id}/transitions`, { data: { to: "validated" } });
        expect([403, 404]).toContain(notRegional.status());
        const detail = await openLot(admin.page, batch);
        await expect(detail).toContainText(msg("state.regionalReview"));
        await detail.getByRole("group", { name: msg("val.actions.aria") }).getByRole("button", { name: msg("val.action.validate") }).click();
        const dialog = admin.page.getByRole("dialog", { name: msg("val.dialog.validate.title", "fr", { id: batch.code }) });
        await dialog.getByRole("button", { name: msg("val.action.validate") }).click();
        await expect(admin.page.getByText(msg("val.toast.validated"))).toBeVisible();
        await expect(detail).toContainText(stateLabel("validated"));
      });

      await test.step("the project manager publishes; the history shows the four steps", async () => {
        const manager = await as("project_manager");
        const detail = await openLot(manager.page, batch);
        await detail.getByRole("group", { name: msg("val.actions.aria") }).getByRole("button", { name: msg("val.action.publish"), exact: true }).click();
        const dialog = manager.page.getByRole("dialog", { name: msg("val.dialog.publish.title", "fr", { id: batch.code }) });
        await dialog.getByRole("button", { name: msg("val.action.publish"), exact: true }).click();
        await expect(manager.page.getByText(msg("val.toast.published"))).toBeVisible();
        await detail.getByRole("tab", { name: msg("val.tab.history") }).click();
        const history = detail.getByRole("list", { name: msg("val.history.aria") });
        for (const label of [stateLabel("under_review"), msg("state.regionalReview"), stateLabel("validated"), stateLabel("published")]) {
          await expect(history.getByRole("listitem").filter({ hasText: `→ ${label}` })).toHaveCount(1);
        }
      });
    } finally {
      const back = await admin.api.put(`/api/core/projects/${demo.id}/workflow`, { data: restore });
      expect(back.status()).toBe(200);
    }
  });

  test("each project role sees the validation screen with the list of batches of its project", async ({ as }) => {
    for (const role of ["country_analyst", "hq_reviewer", "project_manager"] as DemoRole[]) {
      const { page } = await as(role);
      await page.goto("/validation");
      await expect(page.getByRole("heading", { name: msg("val.title"), level: 1 })).toBeVisible();
      await expect(page.getByRole("heading", { name: msg("val.list.title"), level: 2 })).toBeVisible();
      await expect(page.getByRole("table").first()).toBeVisible();
      await expect(page.getByRole("table").first().getByRole("row").nth(1)).toBeVisible();
    }
  });
});
