#!/usr/bin/env node
// Load test of the read screens (R-NF-6: a screen in under 3 s). No dependency: Node >= 22 (global fetch).
// Procedure, environment and interpretation: docs/runbooks/test-de-charge.md.
//
//   LOADTEST_BASE_URL=https://staging.example LOADTEST_CONFIRM_HOST=staging.example \
//   LOADTEST_EMAIL=analyste@demo.mdp.test LOADTEST_PASSWORD=... node scripts/loadtest/loadtest.mjs
//
// One sign-in, then LOADTEST_CONCURRENCY virtual users run the scenarios in turn for LOADTEST_DURATION_S seconds:
//   dashboard  indicators, then the key figures (groupBy none) and a weekly series of each KPI indicator
//   map        layers, timeline, choropleth (district, week) and symbols of the map indicator
//   fmp        monitoring points: site summary, sites, then KPIs, origins and profile of one site
//   filters    a field-filtered query (served from the observations, the expensive path)
// Prints p50 / p95 / p99 per endpoint and per scenario, and the error rate. Exit code 1 when the error rate is above
// LOADTEST_MAX_ERROR_RATE (default 0.01) or a scenario p95 is above LOADTEST_P95_BUDGET_MS (default 3000).
import { writeFileSync } from "node:fs";

const env = process.env;
const int = (name, fallback, min = 1) => {
  const v = env[name] === undefined || env[name] === "" ? fallback : Number(env[name]);
  if (!Number.isInteger(v) || v < min) throw new Error(`${name} must be an integer >= ${min}`);
  return v;
};

const config = {
  base: (env.LOADTEST_BASE_URL ?? "").replace(/\/+$/, ""),
  confirmHost: env.LOADTEST_CONFIRM_HOST ?? "",
  email: env.LOADTEST_EMAIL ?? "",
  password: env.LOADTEST_PASSWORD ?? "",
  projectId: env.LOADTEST_PROJECT_ID ?? "",
  concurrency: int("LOADTEST_CONCURRENCY", 10),
  durationS: int("LOADTEST_DURATION_S", 60),
  timeoutMs: int("LOADTEST_TIMEOUT_MS", 30_000),
  scenarios: (env.LOADTEST_SCENARIOS ?? "dashboard,map,fmp,filters").split(",").map((s) => s.trim()).filter(Boolean),
  fields: env.LOADTEST_FIELDS ?? JSON.stringify([{ field: "sex", op: "eq", values: ["female"] }]),
  maxErrorRate: Number(env.LOADTEST_MAX_ERROR_RATE ?? 0.01),
  p95BudgetMs: int("LOADTEST_P95_BUDGET_MS", 3000),
  out: env.LOADTEST_OUT ?? "",
};

function fail(message) {
  console.error(message);
  process.exit(2);
}

if (!/^https?:\/\/[^/\s]+/.test(config.base)) fail("LOADTEST_BASE_URL is required (e.g. https://staging.example)");
// Explicit confirmation of the target: a load test is never run against an instance by accident.
if (new URL(config.base).host !== config.confirmHost) fail("LOADTEST_CONFIRM_HOST must repeat the host of LOADTEST_BASE_URL");
if (!config.email || !config.password) fail("LOADTEST_EMAIL and LOADTEST_PASSWORD are required (a demonstration account)");
const KNOWN = new Set(["dashboard", "map", "fmp", "filters"]);
for (const s of config.scenarios) if (!KNOWN.has(s)) fail(`Unknown scenario: ${s}`);
try {
  JSON.parse(config.fields);
} catch {
  fail("LOADTEST_FIELDS must be JSON");
}

// ------------------------------------------------------------------ HTTP

let cookie = "";
const samples = new Map(); // name -> { ms: number[], errors: number, statuses: Map }

function record(name, ms, ok, status) {
  let s = samples.get(name);
  if (!s) samples.set(name, (s = { ms: [], errors: 0, statuses: new Map() }));
  s.ms.push(ms);
  if (!ok) s.errors++;
  s.statuses.set(status, (s.statuses.get(status) ?? 0) + 1);
}

async function call(name, path, init = {}, track = null) {
  const started = performance.now();
  let status = "network";
  try {
    const res = await fetch(config.base + path, {
      ...init,
      headers: { accept: "application/json", origin: config.base, ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    status = String(res.status);
    const body = res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text();
    record(name, performance.now() - started, res.ok, status);
    if (!res.ok && track) track.errors++;
    return res.ok ? body : null;
  } catch (err) {
    if (err?.name === "TimeoutError") status = "timeout";
    record(name, performance.now() - started, false, status);
    if (track) track.errors++;
    return null;
  }
}

const q = (params) => "?" + new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString();

// ------------------------------------------------------------------ setup

async function login() {
  const res = await fetch(`${config.base}/api/core/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: config.base },
    body: JSON.stringify({ email: config.email, password: config.password }),
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!res.ok) fail(`Sign-in failed: HTTP ${res.status}`);
  const body = await res.json();
  if (body.mfaRequired || body.mustChangePassword) fail("The load test account must not require MFA or a password change");
  const session = res.headers.getSetCookie().find((c) => c.startsWith("mdp_session="));
  if (!session) fail("No session cookie in the sign-in response");
  cookie = session.split(";")[0];
}

const isoDay = (d) => d.toISOString().slice(0, 10);

async function discover() {
  let projectId = config.projectId;
  if (!projectId) {
    const projects = await call("setup", "/api/core/projects");
    projectId = projects?.items?.find((p) => p.status !== "archived")?.id ?? projects?.items?.[0]?.id;
    if (!projectId) fail("No readable project: set LOADTEST_PROJECT_ID");
  }
  const indicators = (await call("setup", `/api/analytics/indicators${q({ projectId })}`))?.items ?? [];
  if (!indicators.length) fail("The project has no active indicator");
  const kpis = indicators.filter((i) => i.display?.kpi).slice(0, 5);
  const mapIndicator = indicators.find((i) => i.display?.mapLayer && i.kind === "count") ?? indicators.find((i) => i.kind === "count") ?? indicators[0];
  const timeline = await call("setup", `/api/analytics/map/timeline${q({ projectId, indicator: mapIndicator.id })}`);
  // Period: the last 90 days that hold data (synthetic data sets often stop in the past).
  const end = timeline?.end ? new Date(`${timeline.end.slice(0, 10)}T00:00:00Z`) : new Date();
  const start90 = new Date(end.getTime() - 89 * 86_400_000);
  const start = timeline?.start && new Date(`${timeline.start.slice(0, 10)}T00:00:00Z`) > start90 ? new Date(`${timeline.start.slice(0, 10)}T00:00:00Z`) : start90;
  const sites = (await call("setup", `/api/analytics/sites${q({ projectId })}`))?.items ?? [];
  return {
    projectId,
    kpis: kpis.length ? kpis : indicators.slice(0, 3),
    mapIndicator,
    filterIndicator: mapIndicator,
    from: isoDay(start),
    to: isoDay(end),
    site: sites[0]?.id ?? null,
  };
}

// ------------------------------------------------------------------ scenarios

// Each scenario receives `get(name, path)`, which counts its own failures (the scenario row of the report).
function scenarios(ctx) {
  const period = { projectId: ctx.projectId, from: ctx.from, to: ctx.to };
  return {
    dashboard: async (call) => {
      await call("dashboard.indicators", `/api/analytics/indicators${q({ projectId: ctx.projectId })}`);
      await Promise.all(
        ctx.kpis.flatMap((i) => [
          call("dashboard.keyFigure", `/api/analytics/query${q({ ...period, indicatorId: i.id, groupBy: "none", compareDays: 7 })}`),
          call("dashboard.series", `/api/analytics/query${q({ ...period, indicatorId: i.id, groupBy: "time", step: "week" })}`),
        ]),
      );
    },
    map: async (call) => {
      const ind = ctx.mapIndicator.id;
      await call("map.layers", `/api/analytics/map/layers${q({ projectId: ctx.projectId })}`);
      await Promise.all([
        call("map.timeline", `/api/analytics/map/timeline${q({ projectId: ctx.projectId, indicator: ind })}`),
        call("map.choropleth", `/api/analytics/map/choropleth${q({ projectId: ctx.projectId, indicator: ind, day: ctx.to, step: "week", level: "district" })}`),
        call("map.symbols", `/api/analytics/map/symbols${q({ projectId: ctx.projectId, indicator: ind, day: ctx.to, step: "week" })}`),
      ]);
    },
    fmp: async (call) => {
      await Promise.all([
        call("fmp.summary", `/api/analytics/site-summary${q({ projectId: ctx.projectId })}`),
        call("fmp.sites", `/api/analytics/sites${q({ projectId: ctx.projectId })}`),
      ]);
      if (!ctx.site) return;
      const site = encodeURIComponent(ctx.site);
      await Promise.all([
        call("fmp.kpis", `/api/analytics/sites/${site}/kpis${q(period)}`),
        call("fmp.origins", `/api/analytics/sites/${site}/origins${q(period)}`),
        call("fmp.profile", `/api/analytics/sites/${site}/profile${q(period)}`),
      ]);
    },
    filters: async (call) => {
      await call("filters.query", `/api/analytics/query${q({ ...period, indicatorId: ctx.filterIndicator.id, groupBy: "time", step: "week", fields: config.fields })}`);
    },
  };
}

// ------------------------------------------------------------------ run and report

function pct(sorted, p) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

function summarise(name, s) {
  const sorted = [...s.ms].sort((a, b) => a - b);
  return {
    name,
    count: sorted.length,
    errors: s.errors,
    errorRate: sorted.length ? s.errors / sorted.length : 0,
    p50: Math.round(pct(sorted, 50)),
    p95: Math.round(pct(sorted, 95)),
    p99: Math.round(pct(sorted, 99)),
    max: Math.round(sorted[sorted.length - 1] ?? 0),
    statuses: Object.fromEntries(s.statuses),
  };
}

async function main() {
  await login();
  const ctx = await discover();
  console.log(`Target ${config.base}, project ${ctx.projectId}, period ${ctx.from} .. ${ctx.to}, ${config.concurrency} users, ${config.durationS} s, scenarios ${config.scenarios.join(", ")}`);
  samples.delete("setup");
  const runs = scenarios(ctx);
  const deadline = Date.now() + config.durationS * 1000;
  const started = Date.now();
  let turn = 0;
  await Promise.all(
    Array.from({ length: config.concurrency }, async (_, user) => {
      let i = user;
      while (Date.now() < deadline) {
        const name = config.scenarios[i++ % config.scenarios.length];
        const t = performance.now();
        const track = { errors: 0 };
        await runs[name]((n, path) => call(n, path, {}, track));
        record(`scenario.${name}`, performance.now() - t, track.errors === 0, "scenario");
        turn++;
      }
    }),
  );
  const elapsed = (Date.now() - started) / 1000;
  const rows = [...samples.entries()].map(([name, s]) => summarise(name, s)).sort((a, b) => a.name.localeCompare(b.name));
  const requests = rows.filter((r) => !r.name.startsWith("scenario."));
  const total = requests.reduce((a, r) => a + r.count, 0);
  const errors = requests.reduce((a, r) => a + r.errors, 0);
  console.log("");
  console.log("name".padEnd(24) + "count".padStart(7) + "err".padStart(6) + "p50".padStart(8) + "p95".padStart(8) + "p99".padStart(8) + "max".padStart(8) + "  statuses");
  for (const r of rows) {
    console.log(
      r.name.padEnd(24) + String(r.count).padStart(7) + String(r.errors).padStart(6) + `${r.p50}`.padStart(8) + `${r.p95}`.padStart(8) + `${r.p99}`.padStart(8) + `${r.max}`.padStart(8) + "  " + JSON.stringify(r.statuses),
    );
  }
  const errorRate = total ? errors / total : 0;
  console.log(`\n${total} requests in ${elapsed.toFixed(1)} s (${(total / elapsed).toFixed(1)} req/s), ${turn} scenario runs, error rate ${(errorRate * 100).toFixed(2)} % (times in ms)`);
  const slow = rows.filter((r) => r.name.startsWith("scenario.") && r.p95 > config.p95BudgetMs);
  if (config.out) writeFileSync(config.out, JSON.stringify({ config: { ...config, password: undefined }, ctx, elapsed, total, errorRate, rows }, null, 2));
  if (errorRate > config.maxErrorRate) console.log(`FAIL: error rate above ${config.maxErrorRate}`);
  for (const r of slow) console.log(`FAIL: ${r.name} p95 ${r.p95} ms above ${config.p95BudgetMs} ms`);
  process.exit(errorRate > config.maxErrorRate || slow.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(2);
});
