import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, msg, test } from "./fixtures";

/** Administration, forms: offline import of a synthetic XLSForm (ADR-0023); the form is marked "offline". */
test.describe("Administration: XLSForm import", () => {
  test("an administrator imports the synthetic FMR XLSForm, which appears offline; a second import changes nothing", async ({ as }, testInfo) => {
    const fixture = join(testInfo.config.rootDir, "..", "..", "worker", "ingestion", "test", "fixtures", "xlsform", "fmr-synthetic.xlsx");
    expect(existsSync(fixture), `fixture ${fixture}`).toBe(true);

    const { page } = await as("administrator");
    await page.goto("/admin/forms");
    await expect(page.getByRole("heading", { name: msg("adm.forms.title"), level: 1 })).toBeVisible();

    const fileInput = page.getByLabel(msg("adm.forms.import.file"));
    await fileInput.setInputFiles(fixture);
    const result = page.getByRole("heading", { level: 2, name: new RegExp(`^${msg("adm.forms.import.resultTitle", "fr", { form: "" }).trim()}`) });
    await expect(result).toBeVisible({ timeout: 30_000 });
    const formName = ((await result.textContent()) ?? "").split(":").slice(1).join(":").trim();
    expect(formName.length).toBeGreaterThan(0);
    await expect(page.getByText(msg("adm.forms.import.offlineHelp"))).toBeVisible();

    // The list shows the form with the "offline" state; once chosen, its project selector is named after the form.
    const item = page.getByRole("button").filter({ hasText: formName }).first();
    await expect(item).toBeVisible();
    await expect(item.getByText(msg("adm.forms.status.offline"), { exact: true })).toBeVisible();
    await item.click();
    await expect(page.getByLabel(msg("adm.forms.projectFor", "fr", { form: formName }))).toBeVisible();
    // Its field mapping and its versions are one tab away; the data usage needs a project first.
    await page.getByRole("tab", { name: msg("adm.forms.tab.usage") }).click();
    await expect(page.getByText(msg("adm.forms.usage.unmapped"))).toBeVisible();
    await page.getByRole("tab", { name: msg("adm.forms.tab.versions") }).click();
    await expect(page.getByRole("table", { name: msg("adm.forms.versions.caption", "fr", { form: formName }) })).toBeVisible();

    // Idempotence: the same file again is recognised as identical (no new version).
    await fileInput.setInputFiles(fixture);
    await expect(page.getByText(msg("adm.forms.import.unchanged", "fr", { form: formName }))).toBeVisible({ timeout: 30_000 });
  });

  test("a project role can neither open the administration nor import a form", async ({ as }, testInfo) => {
    const fixture = join(testInfo.config.rootDir, "..", "..", "worker", "ingestion", "test", "fixtures", "xlsform", "fms-synthetic.xlsx");
    const { page, api } = await as("country_analyst");
    await page.goto("/admin/forms");
    await expect(page.getByRole("alert").filter({ hasText: msg("common.forbidden") })).toBeVisible();
    const res = await api.post("/api/ingestion/forms/import-xlsform", {
      multipart: { file: { name: "fms-synthetic.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: readFileSync(fixture) } },
    });
    expect(res.status()).toBe(403);
  });
});
