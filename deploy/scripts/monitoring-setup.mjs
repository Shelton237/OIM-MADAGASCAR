#!/usr/bin/env node
// Creates the external monitors of the platform (docs/runbooks/supervision.md §0), idempotently:
//   - UptimeRobot: keyword monitor on <MDP_PUBLIC_URL>/api/health (alert when '"status":"ok"' is missing, i.e. HTTP error,
//     timeout or degraded database) and HTTP monitor on <MDP_PUBLIC_URL>/login (Apache, TLS, application);
//   - healthchecks.io: "mdp-backup" (daily backup signal, deploy/scripts/backup.sh) and "mdp-worker" (worker heartbeat,
//     apps/worker/src/heartbeat.ts).
// Monitors that already exist (same name) are kept as they are. The script prints the two ping URLs to put in
// deploy/backup.env (BACKUP_HEARTBEAT_URL) and deploy/.env (WORKER_HEARTBEAT_URL). It never prints the API keys.
//
// Environment:
//   UPTIMEROBOT_API_KEY   main API key of the UptimeRobot account (My Settings > API Settings); optional
//   HEALTHCHECKS_API_KEY  read-write API key of the healthchecks.io project (Settings > API Access); optional
//   MDP_PUBLIC_URL        default https://oim-madagascar.carebusinessconsulting.com
//   MONITOR_PREFIX        name prefix of the monitors, default "MDP"
//   HEALTHCHECKS_API_URL  default https://healthchecks.io (self-hosted instance: its base URL)
//   WORKER_HEARTBEAT_INTERVAL_SECONDS  default 300 (must match the worker's value)
// Usage (no Node on the host needed):
//   docker run --rm -e UPTIMEROBOT_API_KEY -e HEALTHCHECKS_API_KEY -e MDP_PUBLIC_URL \
//     -v "$rel/deploy/scripts:/s:ro" node:22-alpine node /s/monitoring-setup.mjs [--dry-run]

const UPTIMEROBOT_API = "https://api.uptimerobot.com/v2";

export function planMonitors(env = {}) {
  const base = (env.MDP_PUBLIC_URL || "https://oim-madagascar.carebusinessconsulting.com").trim().replace(/\/+$/, "");
  if (!/^https:\/\/[^\s/]+/.test(base)) throw new Error("MDP_PUBLIC_URL must be an https URL");
  const prefix = (env.MONITOR_PREFIX || "MDP").trim();
  const interval = Number(env.WORKER_HEARTBEAT_INTERVAL_SECONDS || 300);
  if (!Number.isInteger(interval) || interval < 60 || interval > 3600) throw new Error("WORKER_HEARTBEAT_INTERVAL_SECONDS must be between 60 and 3600");
  return {
    uptime: [
      { friendly_name: `${prefix} - API health`, url: `${base}/api/health`, type: 2, keyword_type: 2, keyword_value: '"status":"ok"', interval: 300 },
      { friendly_name: `${prefix} - Login page`, url: `${base}/login`, type: 1, interval: 300 },
    ],
    checks: [
      {
        name: `${prefix.toLowerCase()}-backup`,
        envVar: "BACKUP_HEARTBEAT_URL",
        envFile: "deploy/backup.env",
        desc: "Daily PostgreSQL backup (deploy/scripts/backup.sh, cron 01:30). Failure or no signal = no backup.",
        timeout: 86400,
        grace: 7200,
      },
      {
        name: `${prefix.toLowerCase()}-worker`,
        envVar: "WORKER_HEARTBEAT_URL",
        envFile: "deploy/.env",
        desc: "Worker heartbeat (database, pg-boss, KoBo catch-up freshness). Failure or no signal = background processing stopped.",
        timeout: interval,
        grace: Math.max(600, interval * 2),
      },
    ],
  };
}

async function uptimeRobot(fetchFn, method, apiKey, params = {}) {
  const body = new URLSearchParams({ api_key: apiKey, format: "json", ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
  const res = await fetchFn(`${UPTIMEROBOT_API}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "cache-control": "no-cache" },
    body,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.stat !== "ok") {
    const detail = json.error ? JSON.stringify(json.error) : `HTTP ${res.status}`;
    throw new Error(`UptimeRobot ${method} failed: ${detail}`);
  }
  return json;
}

export async function setupUptimeRobot({ apiKey, monitors, fetchFn, dryRun = false, out = console.log }) {
  const results = [];
  if (dryRun) {
    for (const m of monitors) out(`[dry-run] UptimeRobot: would create "${m.friendly_name}" -> ${m.url}`);
    return monitors.map((m) => ({ name: m.friendly_name, action: "dry-run" }));
  }
  const existing = await uptimeRobot(fetchFn, "getMonitors", apiKey, { limit: 50 });
  const names = new Set((existing.monitors || []).map((m) => m.friendly_name));
  const contacts = await uptimeRobot(fetchFn, "getAlertContacts", apiKey);
  // Every alert contact of the account (its e-mail at least), immediate alert, no repeat.
  const alertContacts = (contacts.alert_contacts || []).map((c) => `${c.id}_0_0`).join("-");
  for (const m of monitors) {
    if (names.has(m.friendly_name)) {
      out(`UptimeRobot: "${m.friendly_name}" already exists, kept`);
      results.push({ name: m.friendly_name, action: "kept" });
      continue;
    }
    await uptimeRobot(fetchFn, "newMonitor", apiKey, { ...m, ...(alertContacts ? { alert_contacts: alertContacts } : {}) });
    out(`UptimeRobot: "${m.friendly_name}" created -> ${m.url}`);
    results.push({ name: m.friendly_name, action: "created" });
  }
  return results;
}

export async function setupHealthchecks({ apiKey, apiUrl, checks, fetchFn, dryRun = false, out = console.log }) {
  const base = (apiUrl || "https://healthchecks.io").replace(/\/+$/, "");
  const results = [];
  for (const c of checks) {
    if (dryRun) {
      out(`[dry-run] healthchecks.io: would create "${c.name}" (period ${c.timeout} s, grace ${c.grace} s)`);
      results.push({ name: c.name, action: "dry-run", pingUrl: null, envVar: c.envVar, envFile: c.envFile });
      continue;
    }
    const res = await fetchFn(`${base}/api/v3/checks/`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      // unique: an existing check with the same name is returned (HTTP 200) instead of a duplicate being created.
      body: JSON.stringify({ name: c.name, slug: c.name, tags: "mdp", desc: c.desc, timeout: c.timeout, grace: c.grace, channels: "*", unique: ["name"] }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.status !== 200 && res.status !== 201) throw new Error(`healthchecks.io: creating "${c.name}" failed (HTTP ${res.status}${json.error ? `: ${json.error}` : ""})`);
    if (!json.ping_url) throw new Error(`healthchecks.io: no ping URL returned for "${c.name}" (use a read-write API key, not a read-only one)`);
    out(`healthchecks.io: "${c.name}" ${res.status === 201 ? "created" : "already exists, kept"}`);
    results.push({ name: c.name, action: res.status === 201 ? "created" : "kept", pingUrl: json.ping_url, envVar: c.envVar, envFile: c.envFile });
  }
  return results;
}

export async function main({ argv = process.argv.slice(2), env = process.env, fetchFn = fetch, out = console.log } = {}) {
  const dryRun = argv.includes("--dry-run");
  const plan = planMonitors(env);
  const urKey = (env.UPTIMEROBOT_API_KEY || "").trim();
  const hcKey = (env.HEALTHCHECKS_API_KEY || "").trim();
  if (!urKey && !hcKey && !dryRun) {
    throw new Error("Set UPTIMEROBOT_API_KEY and/or HEALTHCHECKS_API_KEY (see docs/runbooks/supervision.md)");
  }
  if (urKey || dryRun) await setupUptimeRobot({ apiKey: urKey, monitors: plan.uptime, fetchFn, dryRun, out });
  else out("UptimeRobot: skipped (UPTIMEROBOT_API_KEY not set)");
  let checks = [];
  if (hcKey || dryRun) checks = await setupHealthchecks({ apiKey: hcKey, apiUrl: env.HEALTHCHECKS_API_URL, checks: plan.checks, fetchFn, dryRun, out });
  else out("healthchecks.io: skipped (HEALTHCHECKS_API_KEY not set)");
  const lines = checks.filter((c) => c.pingUrl).map((c) => `${c.envFile}: ${c.envVar}=${c.pingUrl}`);
  if (lines.length) {
    out("");
    out("Add these lines on the server (keep them out of the repository and of tickets), then restart the worker:");
    for (const l of lines) out(`  ${l}`);
  }
  return { dryRun, checks };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
