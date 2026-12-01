#!/usr/bin/env node
// Load test of the reception chain: sends synthetic flow-register (FMR) submissions through the same door as
// KoboToolbox (POST /api/ingestion/webhook), then waits for the worker and reports the throughput.
// No dependency: Node >= 22. Procedure and interpretation: docs/runbooks/test-de-charge.md.
//
//   LOADTEST_BASE_URL=https://mdp-test.example LOADTEST_CONFIRM_HOST=mdp-test.example \
//   LOADTEST_EMAIL=admin@demo.mdp.test LOADTEST_PASSWORD=... LOADTEST_WEBHOOK_SECRET=... \
//   LOADTEST_FORM=xlsform-essai-charge-fmr LOADTEST_COUNT=5000 node scripts/loadtest/inject-fmr.mjs
//
// Guards: the host must be repeated (LOADTEST_CONFIRM_HOST) and the target must be an OFFLINE form, that is a
// questionnaire imported from its XLSForm file and not attached to a KoBo asset. Such a form is skipped by the
// catch-up and by the reconciliation, so injected records are never compared with KoBo; a form fed by KoBo is refused.
//
// Every value is generated from LOADTEST_SEED: nothing comes from a real submission and no name of a person is
// produced. The same seed gives the same records with the same identifiers, and reception is idempotent on the
// identifier: running 5000, then 20000, then 50000 with one seed ends with 50000 records, not 75000.
// The payload follows apps/worker/ingestion/src/synthetic.ts (syntheticFmrSubmissions); keep both in step.
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// ------------------------------------------------------------------ generator (pure)

/** Small deterministic PRNG (mulberry32), as in the ingestion tests. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (r, list) => list[Math.floor(r() * list.length)];
const int = (r, min, max) => min + Math.floor(r() * (max - min + 1));
const hex = (r, n) => Array.from({ length: n }, () => "0123456789abcdef"[Math.floor(r() * 16)]).join("");
const uuid = (r) => `${hex(r, 8)}-${hex(r, 4)}-4${hex(r, 3)}-a${hex(r, 3)}-${hex(r, 12)}`;

/** Positions of the monitoring points by site code; unknown codes get a default position. */
const SITE_POSITIONS = {
  port_intl: [-15.717, 46.313], port_be: [-15.717, 46.313], quai_orange: [-15.721, 46.316], parckage_aranta: [-15.712, 46.335],
  aeroport_mjn: [-15.667, 46.351], mjn_aeroport: [-15.667, 46.351], parckage_sanfily: [-23.354, 43.667], parckage_tsongobory: [-23.346, 43.678],
  tle_aeroport: [-23.383, 43.728], port_laka: [-23.358, 43.657],
};
const BOENY = { region: "Boeny", district: "Mahajanga I", commune: "Mahajanga" };
const TOLIARA = { region: "Atsimo Andrefana", district: "Toliara I", commune: "Toliara" };
/** Administrative chain of each site (public reference names). */
const SITE_ADMIN = {
  port_intl: BOENY, port_be: BOENY, quai_orange: BOENY, parckage_aranta: BOENY,
  aeroport_mjn: { region: "Boeny", district: "Mahajanga II", commune: "Belobaka" },
  mjn_aeroport: { region: "Boeny", district: "Mahajanga II", commune: "Belobaka" },
  parckage_sanfily: TOLIARA, parckage_tsongobory: TOLIARA, port_laka: TOLIARA,
  tle_aeroport: { region: "Atsimo Andrefana", district: "Toliara II", commune: "Mitsinjo Betanimena" },
};

/** Path of the unique question with that name; the bare name when the schema does not have it exactly once. */
export function pathOf(schema, name) {
  const hits = schema.fields.filter((f) => f.name === name);
  return hits.length === 1 ? hits[0].path : name;
}

function choicesOf(schema, listName, fallback) {
  const names = schema.choices.filter((c) => c.listName === listName).map((c) => c.name);
  return names.length ? names : fallback;
}

/**
 * Yields `count` synthetic FMR submissions shaped like the KoBo data API output.
 * `schema` = { fields: [{ path, name }], choices: [{ listName, name }] } (GET /api/ingestion/forms/:id/schema).
 */
export function* fmrSubmissions(schema, opts) {
  const r = rng(opts.seed ?? 42);
  const days = opts.days ?? 56;
  const from = opts.from ?? new Date(Date.UTC(2026, 2, 2));
  const sites = opts.siteCodes?.length ? opts.siteCodes : choicesOf(schema, "nom_fmp", ["port_intl"]);
  const enumerators = choicesOf(schema, "enumerateur", ["enum_01"]);
  const transports = choicesOf(schema, "transport_types", ["bus", "boat", "foot"]);
  const nationalities = choicesOf(schema, "nationalities", ["madagascar", "comoros", "france"]).filter((n) => !["dnk", "pnta", "add_list"].includes(n));
  const p = (name) => pathOf(schema, name);
  for (let i = 0; i < opts.count; i++) {
    const day = int(r, 0, days - 1);
    const at = new Date(from.getTime() + day * 86_400_000 + int(r, 6 * 60, 17 * 60) * 60_000 + (i % 60) * 1000);
    const site = pick(r, sites);
    const enumerator = pick(r, enumerators);
    const id = uuid(r);
    const admin = SITE_ADMIN[site] ?? BOENY;
    const [lat, lon] = SITE_POSITIONS[site] ?? [-18.9, 47.5];
    const direction = pick(r, ["entree", "entree", "sortie", "transit"]);
    const men = int(r, 0, 12);
    const women = int(r, 0, 10);
    const boys = int(r, 0, 4);
    const girls = int(r, 0, 4);
    const total = men + women + boys + girls;
    const suffix = direction === "entree" ? "enter" : "leave";
    const nat = pick(r, nationalities);
    const jitter = () => (r() - 0.5) * 0.002;
    const body = {
      [p("m2682_meta_date_auto")]: new Date(at.getTime() - 20 * 60_000).toISOString(),
      [p("m1650_loc_gps_coords")]: `${lat.toFixed(6)} ${lon.toFixed(6)} 8.0 4.0`,
      [p("m1855_meta_assessment_date")]: at.toISOString().slice(0, 10),
      [p("m0641_fmr_fmp_code")]: site,
      [p("nom_enumerateur")]: enumerator,
      [p("m3085_ki_consent")]: "yes",
      [p("m0303_meta_adm1_pcode")]: admin.region,
      [p("m0304_meta_adm2_pcode")]: admin.district,
      [p("m0305_meta_adm3_pcode")]: admin.commune,
      [p("m0305_meta_adm4_pcode")]: `Fokontany ${int(r, 1, 9)}`,
      [p("m0646_fmr_mode_transport")]: pick(r, transports),
      [p("m2567_fmr_num_nationality")]: 1,
      [p("m0701_fmr_num_nation_ind")]: total,
      [p("type_mouvement")]: direction,
      [p(`m2589_fmr_num_men_${suffix}`)]: men,
      [p(`m2590_fmr_num_women_${suffix}`)]: women,
      [p(`m2591_fmr_num_boys_${suffix}`)]: boys,
      [p(`m2592_fmr_num_girls_${suffix}`)]: girls,
      [p(direction === "entree" ? "nb_personnes_saisie" : "nb_personnes_saisie_sortie")]: String(total),
      [p("m2551_fmr_nationalities_group")]: nat,
      [p("pays_provenance")]: direction === "entree" ? nat : "madagascar",
      [p("pays_destination")]: direction === "entree" ? "madagascar" : nat,
    };
    if (body[p("pays_provenance")] === "madagascar") body[p("region_provenance")] = pick(r, ["Analamanga", "Boeny", "Atsimo Andrefana", "Diana"]);
    if (body[p("pays_destination")] === "madagascar") body[p("region_destination")] = pick(r, ["Analamanga", "Boeny", "Atsimo Andrefana", "Atsinanana"]);
    yield {
      _id: 9_000_000 + i,
      _uuid: id,
      "meta/instanceID": `uuid:${id}`,
      _xform_id_string: opts.assetUid,
      __version__: opts.version,
      _submission_time: at.toISOString().slice(0, 19),
      _submitted_by: "loadtest",
      _status: "submitted_via_web",
      _validation_status: {},
      _geolocation: [Number((lat + jitter()).toFixed(5)), Number((lon + jitter()).toFixed(5))],
      _attachments: [],
      _tags: [],
      _notes: [],
      ...body,
    };
  }
}

/** Reads and checks the environment; throws an Error with a message for the operator. */
export function readConfig(env) {
  const int10 = (name, fallback, min, max) => {
    const v = env[name] === undefined || env[name] === "" ? fallback : Number(env[name]);
    if (!Number.isInteger(v) || v < min || v > max) throw new Error(`${name} must be an integer between ${min} and ${max}`);
    return v;
  };
  const base = (env.LOADTEST_BASE_URL ?? "").replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+/.test(base)) throw new Error("LOADTEST_BASE_URL is required (e.g. https://mdp-test.example)");
  // Explicit confirmation of the target: records are never written to an instance by accident.
  if (new URL(base).host !== (env.LOADTEST_CONFIRM_HOST ?? "")) throw new Error("LOADTEST_CONFIRM_HOST must repeat the host of LOADTEST_BASE_URL");
  for (const name of ["LOADTEST_EMAIL", "LOADTEST_PASSWORD", "LOADTEST_WEBHOOK_SECRET", "LOADTEST_FORM"]) {
    if (!env[name]) throw new Error(`${name} is required`);
  }
  const from = env.LOADTEST_FROM ? new Date(`${env.LOADTEST_FROM}T00:00:00Z`) : null;
  if (from && Number.isNaN(from.getTime())) throw new Error("LOADTEST_FROM must be a date (YYYY-MM-DD)");
  return {
    base,
    email: env.LOADTEST_EMAIL,
    password: env.LOADTEST_PASSWORD,
    secret: env.LOADTEST_WEBHOOK_SECRET,
    form: env.LOADTEST_FORM,
    count: int10("LOADTEST_COUNT", 5000, 1, 200_000),
    seed: int10("LOADTEST_SEED", 42, 0, 2 ** 31),
    days: int10("LOADTEST_DAYS", 56, 1, 366),
    from,
    // The receiver accepts 600 requests a minute per address by default (WEBHOOK_RATE_LIMIT_MAX).
    ratePerMin: int10("LOADTEST_RATE_PER_MIN", 500, 1, 60_000),
    concurrency: int10("LOADTEST_CONCURRENCY", 8, 1, 64),
    waitS: int10("LOADTEST_WAIT_S", 1800, 0, 86_400),
    timeoutMs: int10("LOADTEST_TIMEOUT_MS", 30_000, 1000, 300_000),
    siteCodes: (env.LOADTEST_SITES ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    out: env.LOADTEST_OUT ?? "",
  };
}

// ------------------------------------------------------------------ run

async function main() {
  let config;
  try {
    config = readConfig(process.env);
  } catch (err) {
    console.error(err.message);
    process.exit(2);
  }
  const fail = (message) => {
    console.error(message);
    process.exit(2);
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Sign in (an administrator of the test instance, without MFA) to read the form and to count what arrived.
  const login = await fetch(`${config.base}/api/core/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: config.base },
    body: JSON.stringify({ email: config.email, password: config.password }),
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!login.ok) fail(`Sign-in failed: HTTP ${login.status}`);
  const who = await login.json();
  if (who.mfaRequired || who.mustChangePassword) fail("The load test account must not require MFA or a password change");
  const cookie = login.headers.getSetCookie().find((c) => c.startsWith("mdp_session="))?.split(";")[0];
  if (!cookie) fail("No session cookie in the sign-in response");
  const get = async (path) => {
    const res = await fetch(config.base + path, { headers: { accept: "application/json", cookie }, signal: AbortSignal.timeout(config.timeoutMs) });
    if (!res.ok) fail(`GET ${path.split("?")[0]}: HTTP ${res.status}`);
    return res.json();
  };

  const forms = (await get("/api/ingestion/forms")).items ?? [];
  const form = forms.find((f) => f.id === config.form || f.assetUid === config.form);
  if (!form) fail(`No form with id or asset uid "${config.form}"`);
  if (!form.offline) fail(`"${form.name}" is fed by KoBo: the reconciliation would compare injected records with KoBo. Import an XLSForm copy with its own id_string and target that offline form.`);
  if (!form.projectId) fail(`"${form.name}" is not attached to a project: attach it to the load test project first`);
  const detail = await get(`/api/ingestion/forms/${form.id}`);
  const version = detail.versions?.find((v) => v.id === detail.currentVersionId)?.koboVersionId;
  if (!version) fail("The form has no current version");
  const schema = await get(`/api/ingestion/forms/${form.id}/schema`);
  for (const name of ["m0641_fmr_fmp_code", "type_mouvement", "m2589_fmr_num_men_enter"]) {
    if (!schema.fields.some((f) => f.name === name)) fail(`The form has no question "${name}": it is not a copy of the flow register`);
  }
  // `total` follows the form filter; attention and unresolved places of the form come from the per-form list.
  const count = async () => {
    const page = await get(`/api/ingestion/submissions?projectId=${form.projectId}&formId=${form.id}&limit=1`);
    const mine = page.forms?.find((f) => f.id === form.id);
    return { total: page.total ?? 0, attention: mine?.attention ?? null, unresolvedPlaces: mine?.unresolvedPlaces ?? null };
  };

  const before = await count();
  const from = config.from ?? new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) - config.days * 86_400_000);
  console.log(`Target ${new URL(config.base).host}, form "${form.name}" (${form.assetUid}), ${before.total} records before.`);
  console.log(`Sending ${config.count} records (seed ${config.seed}, ${config.days} days from ${from.toISOString().slice(0, 10)}) at ${config.ratePerMin} a minute at most.`);

  // ---------------------------------------------------------------- send
  const stats = { accepted: 0, duplicate: 0, retried: 0, failed: 0, statuses: {}, ms: [] };
  const source = fmrSubmissions(schema, { assetUid: form.assetUid, version, count: config.count, seed: config.seed, days: config.days, from, siteCodes: config.siteCodes });
  const interval = 60_000 / config.ratePerMin;
  const started = Date.now();
  let slot = started;
  async function send(payload) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const t0 = performance.now();
      let status = "network";
      let retryAfter = 5;
      try {
        const res = await fetch(`${config.base}/api/ingestion/webhook?asset=${encodeURIComponent(form.assetUid)}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-mdp-webhook-secret": config.secret },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(config.timeoutMs),
        });
        status = String(res.status);
        const body = await res.json().catch(() => null);
        stats.ms.push(performance.now() - t0);
        stats.statuses[status] = (stats.statuses[status] ?? 0) + 1;
        if (res.status === 202) {
          stats.accepted++;
          if (body?.duplicate) stats.duplicate++;
          return;
        }
        if (res.status === 401) fail("The receiver refused the secret (HTTP 401): check LOADTEST_WEBHOOK_SECRET");
        if (res.status !== 429 && res.status !== 503) break;
        retryAfter = Math.min(120, Number(res.headers.get("retry-after")) || 5);
      } catch {
        stats.statuses[status] = (stats.statuses[status] ?? 0) + 1;
      }
      stats.retried++;
      await sleep(retryAfter * 1000);
    }
    stats.failed++;
  }
  async function worker() {
    for (;;) {
      const next = source.next();
      if (next.done) return;
      const wait = slot - Date.now();
      slot = Math.max(slot, Date.now()) + interval;
      if (wait > 0) await sleep(wait);
      await send(next.value);
      const done = stats.accepted + stats.failed;
      if (done % 500 === 0) console.log(`  ${done} / ${config.count} sent`);
    }
  }
  await Promise.all(Array.from({ length: config.concurrency }, worker));
  const sendS = (Date.now() - started) / 1000;

  // ---------------------------------------------------------------- wait for the worker
  const expected = before.total + stats.accepted - stats.duplicate;
  let after = await count();
  const waitStarted = Date.now();
  let lastTotal = -1;
  let stableSince = Date.now();
  while (after.total < expected && (Date.now() - waitStarted) / 1000 < config.waitS) {
    if (after.total !== lastTotal) {
      lastTotal = after.total;
      stableSince = Date.now();
      console.log(`  ${after.total - before.total} records stored`);
    } else if (Date.now() - stableSince > 180_000) break; // nothing moved for 3 minutes: duplicates of an earlier run, or a stopped worker
    await sleep(10_000);
    after = await count();
  }
  const totalS = (Date.now() - started) / 1000;
  const failures = (await get(`/api/ingestion/runs?formId=${form.id}&failuresOnly=true&limit=1`)).total ?? null;

  const sorted = stats.ms.toSorted((a, b) => a - b);
  const pct = (q) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]) : null);
  const stored = after.total - before.total;
  const report = {
    host: new URL(config.base).host,
    form: form.assetUid,
    requested: config.count,
    accepted: stats.accepted,
    alreadyQueued: stats.duplicate,
    retried: stats.retried,
    failed: stats.failed,
    statuses: stats.statuses,
    sendSeconds: Math.round(sendS),
    sentPerMinute: Math.round((stats.accepted / sendS) * 60),
    receiverMs: { p50: pct(0.5), p95: pct(0.95), max: pct(1) },
    storedNew: stored,
    storedPerMinute: totalS > 0 ? Math.round((stored / totalS) * 60) : null,
    totalSeconds: Math.round(totalS),
    formTotal: after.total,
    needAttention: after.attention ?? null,
    unresolvedPlaces: after.unresolvedPlaces ?? null,
    journalFailures: failures,
  };
  console.log("\nResult");
  console.table(report.receiverMs);
  for (const [k, v] of Object.entries(report)) if (typeof v !== "object" || v === null) console.log(`  ${k}: ${v}`);
  console.log(`  statuses: ${JSON.stringify(report.statuses)}`);
  if (stored < stats.accepted - stats.duplicate) console.log("  Fewer records stored than accepted: records already present (same seed run before) are not stored twice; otherwise read the ingestion journal.");
  if (config.out) writeFileSync(config.out, JSON.stringify(report, null, 2));
  process.exit(stats.failed > 0 ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
