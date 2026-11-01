import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { expect, request, test as setup } from "@playwright/test";
import { ROLES, loadDemoAccounts, storageStatePath } from "./support/accounts";

/**
 * Setup project: checks the application answers, then signs each demonstration account in through the API and stores
 * its session cookie (storageState). The scenarios reuse these files instead of typing a password in every test,
 * which also keeps the sign-in rate limit (LOGIN_RATE_LIMIT_MAX) out of the way.
 */
setup("the application is up and the demo accounts sign in", async ({ baseURL }, testInfo) => {
  const api = await request.newContext({ baseURL });
  const health = await api.get("/api/health");
  expect(health.status(), "GET /api/health must answer 200 before the campaign starts").toBe(200);
  await api.dispose();

  const accounts = loadDemoAccounts(testInfo.config.rootDir);
  for (const role of ROLES) {
    const file = storageStatePath(testInfo.config.rootDir, role);
    mkdirSync(dirname(file), { recursive: true });
    const session = await request.newContext({ baseURL });
    const res = await session.post("/api/core/auth/login", { data: accounts[role] });
    expect(res.status(), `sign-in of the ${role} demo account (${accounts[role].email})`).toBe(200);
    const body = (await res.json()) as { mustChangePassword: boolean; mfaRequired: boolean };
    expect(body.mustChangePassword, `${role}: the demo account must not require a password change`).toBe(false);
    expect(body.mfaRequired).toBe(false);
    await session.storageState({ path: file });
    await session.dispose();
  }
});
