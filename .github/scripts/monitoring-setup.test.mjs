import { test } from "node:test";
import assert from "node:assert/strict";
import { main, planMonitors, setupHealthchecks, setupUptimeRobot } from "../../deploy/scripts/monitoring-setup.mjs";

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function fakeServices({ existingMonitors = [], existingChecks = [] } = {}) {
  const calls = [];
  const checks = new Set(existingChecks);
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    if (url.startsWith("https://api.uptimerobot.com/v2/")) {
      const method = url.split("/").pop();
      const params = new URLSearchParams(init.body);
      if (params.get("api_key") !== "ur-key") return json(200, { stat: "fail", error: { type: "invalid_parameter", parameter_name: "api_key" } });
      if (method === "getMonitors") return json(200, { stat: "ok", monitors: existingMonitors.map((n, i) => ({ id: i + 1, friendly_name: n })) });
      if (method === "getAlertContacts") return json(200, { stat: "ok", alert_contacts: [{ id: "111" }, { id: "222" }] });
      if (method === "newMonitor") return json(200, { stat: "ok", monitor: { id: 99, status: 1 } });
    }
    if (url === "https://healthchecks.io/api/v3/checks/") {
      if (init.headers["x-api-key"] !== "hc-key") return json(401, { error: "wrong api key" });
      const body = JSON.parse(init.body);
      const existed = checks.has(body.name);
      checks.add(body.name);
      return json(existed ? 200 : 201, { name: body.name, ping_url: `https://hc-ping.com/uuid-${body.name}` });
    }
    return json(404, {});
  };
  return { calls, fetchFn };
}

const quiet = () => undefined;

test("plans the two uptime monitors and the two heartbeat checks from the public URL", () => {
  const plan = planMonitors({ MDP_PUBLIC_URL: "https://mdp.example.org/" });
  assert.deepEqual(plan.uptime.map((m) => m.url), ["https://mdp.example.org/api/health", "https://mdp.example.org/login"]);
  assert.equal(plan.uptime[0].keyword_value, '"status":"ok"');
  assert.equal(plan.uptime[0].keyword_type, 2);
  assert.deepEqual(plan.checks.map((c) => [c.name, c.envVar, c.timeout]), [
    ["mdp-backup", "BACKUP_HEARTBEAT_URL", 86400],
    ["mdp-worker", "WORKER_HEARTBEAT_URL", 300],
  ]);
  assert.throws(() => planMonitors({ MDP_PUBLIC_URL: "http://mdp.example.org" }), /https/);
  assert.throws(() => planMonitors({ WORKER_HEARTBEAT_INTERVAL_SECONDS: "5" }), /INTERVAL/);
});

test("creates the missing UptimeRobot monitors with every alert contact and keeps the existing ones", async () => {
  const { calls, fetchFn } = fakeServices({ existingMonitors: ["MDP - Login page"] });
  const res = await setupUptimeRobot({ apiKey: "ur-key", monitors: planMonitors({}).uptime, fetchFn, out: quiet });
  assert.deepEqual(res.map((r) => r.action), ["created", "kept"]);
  const created = calls.filter((c) => c.url.endsWith("/newMonitor"));
  assert.equal(created.length, 1);
  const params = new URLSearchParams(created[0].init.body);
  assert.equal(params.get("friendly_name"), "MDP - API health");
  assert.equal(params.get("alert_contacts"), "111_0_0-222_0_0");
  assert.equal(params.get("type"), "2");
});

test("reports an UptimeRobot error without echoing the API key", async () => {
  const { fetchFn } = fakeServices();
  await assert.rejects(
    () => setupUptimeRobot({ apiKey: "bad-secret-key", monitors: planMonitors({}).uptime, fetchFn, out: quiet }),
    (err) => /getMonitors failed/.test(err.message) && !err.message.includes("bad-secret-key"),
  );
});

test("creates the healthchecks.io checks idempotently and returns their ping URLs", async () => {
  const { fetchFn } = fakeServices({ existingChecks: ["mdp-backup"] });
  const res = await setupHealthchecks({ apiKey: "hc-key", checks: planMonitors({}).checks, fetchFn, out: quiet });
  assert.deepEqual(res.map((r) => [r.name, r.action, r.pingUrl]), [
    ["mdp-backup", "kept", "https://hc-ping.com/uuid-mdp-backup"],
    ["mdp-worker", "created", "https://hc-ping.com/uuid-mdp-worker"],
  ]);
  await assert.rejects(() => setupHealthchecks({ apiKey: "nope", checks: planMonitors({}).checks, fetchFn, out: quiet }), /HTTP 401/);
});

test("prints the environment lines to set on the server and never the API keys", async () => {
  const { fetchFn } = fakeServices();
  const lines = [];
  await main({ argv: [], env: { UPTIMEROBOT_API_KEY: "ur-key", HEALTHCHECKS_API_KEY: "hc-key" }, fetchFn, out: (l) => lines.push(l) });
  const text = lines.join("\n");
  assert.match(text, /deploy\/backup\.env: BACKUP_HEARTBEAT_URL=https:\/\/hc-ping\.com\/uuid-mdp-backup/);
  assert.match(text, /deploy\/\.env: WORKER_HEARTBEAT_URL=https:\/\/hc-ping\.com\/uuid-mdp-worker/);
  assert.ok(!text.includes("ur-key") && !text.includes("hc-key"));
});

test("dry run calls nothing, and a run without any key is refused", async () => {
  const { calls, fetchFn } = fakeServices();
  await main({ argv: ["--dry-run"], env: {}, fetchFn, out: quiet });
  assert.equal(calls.length, 0);
  await assert.rejects(() => main({ argv: [], env: {}, fetchFn, out: quiet }), /UPTIMEROBOT_API_KEY/);
});
