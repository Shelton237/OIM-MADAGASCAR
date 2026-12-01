import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fmrSubmissions, pathOf, readConfig } from "./inject-fmr.mjs";

const SCRIPT = fileURLToPath(new URL("./inject-fmr.mjs", import.meta.url));

// A register laid out in groups, as the XLSForm import derives it.
const schema = {
  fields: [
    { path: "intro/m0641_fmr_fmp_code", name: "m0641_fmr_fmp_code" },
    { path: "mouvement/type_mouvement", name: "type_mouvement" },
    { path: "mouvement/entree/m2589_fmr_num_men_enter", name: "m2589_fmr_num_men_enter" },
    { path: "mouvement/sortie/m2589_fmr_num_men_leave", name: "m2589_fmr_num_men_leave" },
  ],
  choices: [
    { listName: "nom_fmp", name: "port_be" },
    { listName: "nom_fmp", name: "quai_orange" },
    { listName: "transport_types", name: "bus" },
  ],
};
const opts = { assetUid: "xlsform-essai", version: "xlsform-1-abc", count: 200, seed: 7, days: 14, from: new Date(Date.UTC(2026, 10, 1)) };

test("the same seed gives the same records, and a longer run starts with the shorter one", () => {
  const a = [...fmrSubmissions(schema, opts)];
  const b = [...fmrSubmissions(schema, { ...opts, count: 500 })];
  assert.equal(a.length, 200);
  assert.deepEqual(b.slice(0, 200), a);
  assert.equal(new Set(b.map((s) => s._uuid)).size, 500);
  assert.notDeepEqual([...fmrSubmissions(schema, { ...opts, seed: 8 })][0]._uuid, a[0]._uuid);
});

test("records follow the questionnaire paths and stay inside the period and the site list", () => {
  assert.equal(pathOf(schema, "type_mouvement"), "mouvement/type_mouvement");
  assert.equal(pathOf(schema, "absent"), "absent");
  for (const s of fmrSubmissions(schema, opts)) {
    assert.match(s._uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(s._xform_id_string, "xlsform-essai");
    assert.equal(s.__version__, "xlsform-1-abc");
    assert.ok(["port_be", "quai_orange"].includes(s["intro/m0641_fmr_fmp_code"]));
    const direction = s["mouvement/type_mouvement"];
    assert.ok(["entree", "sortie", "transit"].includes(direction));
    // Head counts are written on the side of the movement only.
    const men = direction === "entree" ? s["mouvement/entree/m2589_fmr_num_men_enter"] : s["mouvement/sortie/m2589_fmr_num_men_leave"];
    assert.ok(Number.isInteger(men) && men >= 0);
    assert.ok(s._submission_time >= "2026-11-01T06:00:00" && s._submission_time < "2026-11-15T00:00:00", s._submission_time);
    assert.equal(s.m1855_meta_assessment_date, s._submission_time.slice(0, 10));
  }
  assert.ok([...fmrSubmissions(schema, { ...opts, siteCodes: ["aeroport_mjn"] })].every((s) => s["intro/m0641_fmr_fmp_code"] === "aeroport_mjn"));
});

test("the configuration refuses an unconfirmed host, a missing secret and an oversized run", () => {
  const env = {
    LOADTEST_BASE_URL: "https://mdp-test.example/", LOADTEST_CONFIRM_HOST: "mdp-test.example", LOADTEST_EMAIL: "a@b.test",
    LOADTEST_PASSWORD: "x", LOADTEST_WEBHOOK_SECRET: "s", LOADTEST_FORM: "xlsform-essai",
  };
  assert.deepEqual({ base: readConfig(env).base, count: readConfig(env).count, rate: readConfig(env).ratePerMin }, { base: "https://mdp-test.example", count: 5000, rate: 500 });
  assert.throws(() => readConfig({ ...env, LOADTEST_CONFIRM_HOST: "other.example" }), /CONFIRM_HOST/);
  assert.throws(() => readConfig({ ...env, LOADTEST_WEBHOOK_SECRET: "" }), /WEBHOOK_SECRET/);
  assert.throws(() => readConfig({ ...env, LOADTEST_COUNT: "200001" }), /LOADTEST_COUNT/);
  assert.throws(() => readConfig({ ...env, LOADTEST_FROM: "hier" }), /LOADTEST_FROM/);
});

/** Minimal stand-in for the platform: sign-in, form, schema, receiver (with one 429), counts. */
function fakePlatform({ offline }) {
  const seen = new Set();
  let posts = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (url.pathname === "/api/core/auth/login") return send(200, {}, { "set-cookie": "mdp_session=abc; Path=/; HttpOnly" });
      if (url.pathname === "/api/ingestion/webhook") {
        if (req.headers["x-mdp-webhook-secret"] !== "secret-of-the-test") return send(401, {});
        if (++posts === 3) return send(429, {}, { "retry-after": "1" });
        const payload = JSON.parse(raw);
        const duplicate = seen.has(payload._uuid);
        seen.add(payload._uuid);
        return send(202, { status: "accepted", duplicate });
      }
      if (req.headers.cookie !== "mdp_session=abc") return send(401, {});
      if (url.pathname === "/api/ingestion/forms") return send(200, { items: [{ id: "f1", assetUid: "xlsform-essai", name: "Essai", offline, projectId: "p1" }] });
      if (url.pathname === "/api/ingestion/forms/f1") return send(200, { currentVersionId: "v1", versions: [{ id: "v1", koboVersionId: "xlsform-1-abc" }] });
      if (url.pathname === "/api/ingestion/forms/f1/schema") return send(200, schema);
      if (url.pathname === "/api/ingestion/submissions") return send(200, { total: seen.size, forms: [{ id: "f1", attention: 0, unresolvedPlaces: 0 }] });
      if (url.pathname === "/api/ingestion/runs") return send(200, { total: 0 });
      return send(404, {});
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, seen, port: server.address().port })));
}

function run(port, extra = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT], {
      env: {
        PATH: process.env.PATH, LOADTEST_BASE_URL: `http://127.0.0.1:${port}`, LOADTEST_CONFIRM_HOST: `127.0.0.1:${port}`, LOADTEST_EMAIL: "a@b.test",
        LOADTEST_PASSWORD: "x", LOADTEST_WEBHOOK_SECRET: "secret-of-the-test", LOADTEST_FORM: "xlsform-essai", LOADTEST_COUNT: "40",
        LOADTEST_RATE_PER_MIN: "60000", LOADTEST_WAIT_S: "5", ...extra,
      },
    });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code, out }));
  });
}

test("sends every record once, waits after a 429 and reports what was stored", async () => {
  const p = await fakePlatform({ offline: true });
  try {
    const first = await run(p.port);
    assert.equal(first.code, 0, first.out);
    assert.equal(p.seen.size, 40);
    assert.match(first.out, /accepted: 40/);
    assert.match(first.out, /retried: 1/);
    assert.match(first.out, /storedNew: 40/);
    assert.ok(!first.out.includes("secret-of-the-test"));
    // Same seed again: the receiver sees the same identifiers, nothing new is stored.
    const again = await run(p.port);
    assert.equal(again.code, 0, again.out);
    assert.equal(p.seen.size, 40);
    assert.match(again.out, /alreadyQueued: 40/);
  } finally {
    p.server.close();
  }
});

test("refuses a form fed by KoBo and a wrong secret", async () => {
  const kobo = await fakePlatform({ offline: false });
  try {
    const r = await run(kobo.port);
    assert.equal(r.code, 2);
    assert.match(r.out, /fed by KoBo/);
    assert.equal(kobo.seen.size, 0);
  } finally {
    kobo.server.close();
  }
  const p = await fakePlatform({ offline: true });
  try {
    const r = await run(p.port, { LOADTEST_WEBHOOK_SECRET: "wrong" });
    assert.equal(r.code, 2);
    assert.match(r.out, /refused the secret/);
  } finally {
    p.server.close();
  }
});
