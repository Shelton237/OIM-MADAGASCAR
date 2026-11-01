import type { Page } from "@playwright/test";
import { expect, msg, test, type DemoRole } from "./fixtures";
import { demoProject, listDatasets, type DatasetItem } from "./support/api";

/**
 * Validation workflow, two-level circuit of the current version (R-VW-1..6): the mission submits, headquarters
 * validates, the project manager publishes. The three-level circuit (PR #17) is not covered until it is merged.
 * The scenario moves one real batch of the demo data set; it is therefore kept in one test, step by step.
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
