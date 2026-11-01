import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end campaign (docs/qa/recette-e2e.md). Runs against an application already started with the demonstration
 * data set (web + worker + PostgreSQL): the CI job `e2e` starts it, locally see the recipe document.
 *
 * - Chromium only (R-NF: the mission's workstations run Chrome or Edge).
 * - One worker and no parallelism: the scenarios share one database (the validation flow moves real batches).
 * - Trace, screenshot and video are kept only when a test fails, so the report stays small.
 * - The JSON report feeds scripts/e2e-summary.mjs, which writes the dated acceptance record.
 */
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const ci = Boolean(process.env.CI);

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.ts$/,
  fullyParallel: false,
  workers: 1,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  outputDir: "./test-results",
  reporter: [
    ["list"],
    ["html", { outputFolder: "./playwright-report", open: "never" }],
    ["json", { outputFile: "./playwright-report/results.json" }],
  ],
  use: {
    baseURL,
    locale: "fr-FR",
    timezoneId: "Indian/Antananarivo",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects: [
    { name: "setup", testMatch: /global\.setup\.ts/ },
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      dependencies: ["setup"],
    },
  ],
});
