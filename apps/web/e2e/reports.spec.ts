import type { APIRequestContext, Locator } from "@playwright/test";
import { expect, msg, test } from "./fixtures";

const ZIP_MAGIC = Buffer.from("PK");
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

/** Downloads a link with the browser session and checks the file is a real Office archive of the expected type. */
async function expectOfficeFile(api: APIRequestContext, link: Locator, mime: string) {
  const href = await link.getAttribute("href");
  expect(href, "download link without href").toBeTruthy();
  const res = await api.get(href as string);
  expect(res.status(), `${href} -> ${res.status()}`).toBe(200);
  expect(res.headers()["content-type"]).toContain(mime);
  const body = await res.body();
  expect(body.length).toBeGreaterThan(2000);
  expect(body.subarray(0, 2).equals(ZIP_MAGIC)).toBe(true);
}

/** Reports screen (R-RP-1..8): catalogue, sample templates, generation on the demo templates, draft mention. */
test.describe("Reports", () => {
  test("the field catalogue lists the fields and offers the Word and PowerPoint sample templates", async ({ as }) => {
    const { page, api } = await as("country_analyst");
    await page.goto("/reports");
    await expect(page.getByRole("heading", { name: msg("rep.title"), level: 1 })).toBeVisible();
    await expect(page.getByRole("list", { name: msg("rep.sections.title") }).getByRole("listitem").first()).toBeVisible({ timeout: 20_000 });

    await page.getByRole("button", { name: msg("rep.catalog.open") }).click();
    const dialog = page.getByRole("dialog", { name: msg("rep.catalog.title") });
    await expect(dialog).toBeVisible();
    // Fields with their copy buttons, the indicators of the project included.
    await expect.poll(async () => dialog.getByRole("button", { name: new RegExp(`^${msg("rep.catalog.copy")} `) }).count(), { timeout: 20_000 }).toBeGreaterThan(5);
    await expect(dialog.locator("code").filter({ hasText: "{ind." }).first()).toBeVisible();

    await expectOfficeFile(api, dialog.getByRole("link", { name: msg("rep.catalog.sample") }), DOCX);
    await expectOfficeFile(api, dialog.getByRole("link", { name: msg("rep.catalog.samplePptx") }), PPTX);
  });

  test("a Word report is generated from the demo template and can be downloaded", async ({ as }) => {
    test.setTimeout(180_000);
    const { page, api } = await as("country_analyst");
    await page.goto("/reports");
    const exportWord = page.getByRole("button", { name: msg("rep.export.docx") });
    // The demo project has two rounds: none is chosen for the user, and nothing can be exported before the choice.
    const round = page.getByRole("region", { name: msg("rep.params.title") }).getByLabel(msg("rep.params.round"));
    await expect(round.getByRole("option", { name: msg("rep.params.chooseRound") })).toBeAttached({ timeout: 30_000 });
    await expect(round).toHaveValue("");
    await expect(exportWord).toBeDisabled();
    await round.selectOption("round-1");
    await expect(exportWord).toBeEnabled({ timeout: 30_000 });
    await exportWord.click();

    const job = page.locator("#rep-job");
    await expect(job).toContainText(msg("rep.export.status.running"));
    // The worker picks the run up within a few seconds and renders the Word file.
    await expect(job).toContainText(msg("rep.export.status.ready"), { timeout: 120_000 });
    const link = job.getByRole("link", { name: new RegExp(`^${msg("rep.versions.download", "fr", { name: "" }).trim()}`) }).first();
    await expectOfficeFile(api, link, DOCX);

    // The version history lists the file just generated.
    await page.getByRole("button", { name: msg("rep.versions.open") }).click();
    const history = page.getByRole("dialog", { name: msg("rep.versions.title") });
    await expect(history).toBeVisible();
    await expect(history.getByRole("link", { name: new RegExp(`^${msg("rep.versions.download", "fr", { name: "" }).trim()}`) }).first()).toBeVisible({ timeout: 20_000 });
  });

  test("including provisional data announces the draft mention and watermarks the preview", async ({ as }) => {
    const { page } = await as("country_analyst");
    await page.goto("/reports");
    const params = page.getByRole("region", { name: msg("rep.params.title") });
    await expect(params).toBeVisible({ timeout: 20_000 });
    await expect(params.getByText(msg("rep.params.validatedOnly"))).toBeVisible();

    await params.getByLabel(msg("rep.params.includeProvisional")).check();
    const warning = msg("rep.params.provisionalWarning").split("(")[0]?.trim() as string;
    await expect(params).toContainText(warning);
    await expect(params).toContainText("Brouillon");
    await expect(page.getByText(msg("rep.preview.watermark")).first()).toBeVisible({ timeout: 30_000 });
  });
});
