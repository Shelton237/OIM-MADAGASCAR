// Static checks of the optional monitoring stack (deploy/monitoring/, docs/runbooks/supervision.md §7). No container
// and no network: the tools themselves (promtool, amtool, fluent-bit) run in the CI job "monitoring-config".
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dirname, "../..");
const dir = join(root, "deploy/monitoring");
const read = (p) => readFileSync(join(root, p), "utf8");
const compose = read("deploy/monitoring/docker-compose.monitoring.yml");
const alerts = read("deploy/monitoring/prometheus/alerts.yml");
const runbook = read("docs/runbooks/alertes.md");

/** Splits the "services:" section of the compose file into { name: text } using indentation. */
function services(text) {
  const body = text.split(/^services:\n/m)[1].split(/^\S/m)[0];
  const out = {};
  let current = null;
  for (const line of body.split("\n")) {
    const m = /^  ([a-z0-9-]+):\s*$/.exec(line);
    if (m) {
      current = m[1];
      out[current] = "";
    } else if (current) out[current] += `${line}\n`;
  }
  return out;
}

const svc = services(compose);
const toMiB = (v) => {
  const m = /^(\d+)([mg])$/i.exec(v);
  assert.ok(m, `memory limit "${v}" must be <n>m or <n>g`);
  return Number(m[1]) * (m[2].toLowerCase() === "g" ? 1024 : 1);
};

test("monitoring compose: the eight expected services, all behind the monitoring profile", () => {
  assert.deepEqual(Object.keys(svc).sort(), [
    "alertmanager", "blackbox-exporter", "cadvisor", "fluent-bit", "node-exporter", "postgres-exporter", "prometheus", "victorialogs",
  ]);
  for (const [name, text] of Object.entries(svc)) {
    assert.match(text, /^    profiles: \["monitoring"\]$/m, `${name} must only start with the monitoring profile`);
  }
  assert.match(compose, /^name: mdp-monitoring$/m, "separate Compose project: a down cannot touch production");
});

test("monitoring compose: images pinned by version (no latest, no bare name)", () => {
  for (const [name, text] of Object.entries(svc)) {
    const m = /^    image: \$\{[A-Z_]+_IMAGE:-([^}]+)\}$/m.exec(text);
    assert.ok(m, `${name}: image must be "\${X_IMAGE:-repo:tag}"`);
    const tag = m[1].split(":").pop();
    assert.ok(m[1].includes(":") && tag && !/^latest$/i.test(tag) && /\d/.test(tag), `${name}: image ${m[1]} must carry a version tag`);
  }
});

test("monitoring compose: memory limit on every service, total <= 1 GiB", () => {
  let total = 0;
  for (const [name, text] of Object.entries(svc)) {
    const m = /^    mem_limit: \$\{[A-Z_]+:-(\w+)\}$/m.exec(text);
    assert.ok(m, `${name}: mem_limit with a default is required`);
    total += toMiB(m[1]);
    assert.match(text, /^    cpus: /m, `${name}: cpus limit is required`);
  }
  assert.ok(total <= 1024, `total memory ${total} MiB exceeds 1 GiB`);
});

test("monitoring compose: host ports bound to 127.0.0.1 only", () => {
  const ports = [...compose.matchAll(/^ {6}- "([^"]+)"$/gm)].map((m) => m[1]).filter((p) => /:\d+$/.test(p) && /\$\{MON_|^\d/.test(p.split(":")[1] ?? p));
  assert.ok(ports.length >= 3, "prometheus, alertmanager and victorialogs publish a port");
  for (const p of ports) assert.ok(p.startsWith("127.0.0.1:"), `port ${p} must be bound to 127.0.0.1`);
  for (const [name, text] of Object.entries(svc)) {
    assert.doesNotMatch(text, /network_mode:\s*host/, `${name} must not use the host network`);
  }
});

test("monitoring compose: production networks are external, production compose is untouched by it", () => {
  assert.match(compose, /mdp_backend:\n\s+external: true/);
  assert.match(compose, /mdp_frontend:\n\s+external: true/);
  const prod = read("deploy/docker-compose.prod.yml");
  assert.doesNotMatch(prod, /monitoring/i, "the production compose file must not depend on the monitoring stack");
  assert.doesNotMatch(read("deploy/scripts/deploy.sh"), /monitoring/, "deploy.sh must not start the monitoring stack");
});

test("monitoring compose: no secret value, secrets come from files or the server environment", () => {
  assert.doesNotMatch(compose, /^\s+[A-Z_]*(PASSWORD|TOKEN|SECRET)[A-Z_]*:[ \t]*(?!\$\{)\S/m, "secrets only through ${...} interpolation");
  assert.match(compose, /DATA_SOURCE_PASS_FILE:/);
  const sql = read("deploy/monitoring/postgres-exporter/create-monitoring-role.sql");
  assert.doesNotMatch(sql, /PASSWORD\s+'/i, "no password literal in the role script");
});

test("postgres-exporter queries: no payload, personal or secret column is read", () => {
  const q = read("deploy/monitoring/postgres-exporter/queries.yaml");
  const sqlOnly = q.split("\n").filter((l) => !l.trim().startsWith("#") && !/description:/.test(l)).join("\n");
  for (const col of ["payload", "artifact", "data", "output", "actor_email", "ip", "token_encrypted", "secret_encrypted", "error", "last_error", "new_value", "previous_value"]) {
    assert.doesNotMatch(sqlOnly, new RegExp(`\\b[a-z]\\.${col}\\b|\\b${col}\\s*(,|FROM|AS)`, "i"), `column ${col} must not be selected`);
  }
  // Every column read must be granted (column-level grants of create-monitoring-role.sql).
  const sql = read("deploy/monitoring/postgres-exporter/create-monitoring-role.sql");
  for (const col of ["start_after", "completed_on", "next_attempt_at", "last_catchup_at", "last_webhook_at", "occurred_at", "catch_up_interval_min"]) {
    assert.match(sql, new RegExp(`\\b${col}\\b`), `${col} is read by queries.yaml and must be granted`);
  }
});

// --- alert rules ------------------------------------------------------------------------------------------------------
const rules = alerts.split(/^      - alert: /m).slice(1).map((block) => ({ name: block.split("\n")[0].trim(), block }));
const anchor = (heading) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, "").replace(/ /g, "-");
const anchors = new Set([...runbook.matchAll(/^#{2,4} (.+)$/gm)].map((m) => anchor(m[1])));

test("alert rules: severity, family and the five annotations on every alert", () => {
  assert.ok(rules.length >= 30, `expected at least 30 alerts, found ${rules.length}`);
  for (const { name, block } of rules) {
    assert.match(name, /^Mdp[A-Z]\w+$/, `${name}: naming`);
    const sev = /severity: (\w+)/.exec(block)?.[1];
    assert.ok(["critical", "major", "minor", "none"].includes(sev), `${name}: severity ${sev}`);
    assert.match(block, /family: [a-z0-9]+/, `${name}: family label`);
    for (const a of ["summary", "description", "owner", "response_time", "runbook_url"]) {
      assert.match(block, new RegExp(`^ {10}${a}: "`, "m"), `${name}: annotation ${a}`);
    }
  }
});

test("alert rules: every runbook link points to an existing section of docs/runbooks/alertes.md", () => {
  for (const { name, block } of rules) {
    const url = /runbook_url: "([^"]+)"/.exec(block)[1];
    assert.ok(url.startsWith("https://github.com/CARE-BUSINESS-CONSULTING/oim-madagascar/blob/main/docs/runbooks/alertes.md#"), `${name}: ${url}`);
    const a = url.split("#")[1];
    assert.ok(anchors.has(a), `${name}: section #${a} missing in docs/runbooks/alertes.md`);
  }
  // And every alert is named in the runbook.
  for (const { name } of rules) assert.ok(runbook.includes(name), `${name} is not described in docs/runbooks/alertes.md`);
});

test("alert rules: the required scenarios are covered and backups are not duplicated", () => {
  const names = rules.map((r) => r.name);
  for (const n of [
    "MdpPublicHealthDown", "MdpWorkerDown", "MdpDiskSpaceHigh", "MdpDiskSpaceCritical", "MdpMemoryLow", "MdpCpuSaturated",
    "MdpContainerRestarting", "MdpContainerMissing", "MdpPostgresDown", "MdpPostgresConnectionsHigh", "MdpPgBossQueueStalled",
    "MdpKoboCatchUpLate", "MdpDhis2ExportFailed", "MdpHttpServerErrors", "MdpTlsCertificateExpiring",
  ]) assert.ok(names.includes(n), `missing alert ${n}`);
  assert.doesNotMatch(alerts, /alert: \w*Backup/, "backups are watched by healthchecks.io (mdp-backup), not here");
  assert.match(alerts, /< 21\b/, "TLS threshold 21 days");
});

// --- start-up scripts -------------------------------------------------------------------------------------------------
function sh(script, env, args = []) {
  return spawnSync("sh", [join(dir, script), ...args], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
}

test("render.sh: substitutes listed variables, rejects empty or unsafe values and leftovers", () => {
  const tmp = mkdtempSync(join(tmpdir(), "mdp-render-"));
  try {
    const tmpl = join(tmp, "t.yml");
    const out = join(tmp, "o.yml");
    writeFileSync(tmpl, "a: ${MDP_PUBLIC_URL}/api/health\nb: ${MDP_PUBLIC_URL}\n");
    let r = sh("render.sh", { MDP_PUBLIC_URL: "https://mdp.example.org" }, [tmpl, out, "MDP_PUBLIC_URL"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(out, "utf8"), "a: https://mdp.example.org/api/health\nb: https://mdp.example.org\n");
    r = sh("render.sh", { MDP_PUBLIC_URL: "" }, [tmpl, out, "MDP_PUBLIC_URL"]);
    assert.notEqual(r.status, 0);
    for (const bad of ["https://x.org\n  evil: 1", "https://x.org'", "https://x.org&y", 'https://x.org"', "https://x.org $(id)"]) {
      r = sh("render.sh", { MDP_PUBLIC_URL: bad }, [tmpl, out, "MDP_PUBLIC_URL"]);
      assert.notEqual(r.status, 0, `value ${JSON.stringify(bad)} must be refused`);
    }
    writeFileSync(tmpl, "a: ${OTHER}\n");
    r = sh("render.sh", { MDP_PUBLIC_URL: "https://x.org" }, [tmpl, out, "MDP_PUBLIC_URL"]);
    assert.notEqual(r.status, 0, "unresolved placeholder must fail");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("prometheus template: only ${MDP_PUBLIC_URL} is templated and the rules file is mounted", () => {
  const tmpl = read("deploy/monitoring/prometheus/prometheus.yml.tmpl");
  const vars = new Set([...tmpl.matchAll(/\$\{(\w+)\}/g)].map((m) => m[1]));
  assert.deepEqual([...vars], ["MDP_PUBLIC_URL"]);
  assert.match(tmpl, /\/etc\/prometheus\/rules\/alerts\.yml/);
  assert.match(compose, /\.\/prometheus\/alerts\.yml:\/etc\/prometheus\/rules\/alerts\.yml:ro/);
});

function amConfig(env) {
  const tmp = mkdtempSync(join(tmpdir(), "mdp-am-"));
  const r = sh("alertmanager/entrypoint.sh", { ALERTMANAGER_CONFIG_ONLY: "1", OUT_DIR: tmp, ...env });
  const config = existsSync(join(tmp, "alertmanager.yml")) ? readFileSync(join(tmp, "alertmanager.yml"), "utf8") : "";
  return { r, tmp, config };
}

test("alertmanager entrypoint: without SMTP, no e-mail receiver and a warning", () => {
  const { r, tmp, config } = amConfig({});
  try {
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /no alert e-mail will be sent/);
    assert.doesNotMatch(config, /email_configs|smtp_/);
    for (const level of ["critical", "major", "minor", '"null"']) assert.match(config, new RegExp(`- name: ${level}`));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("alertmanager entrypoint: platform SMTP settings reused, password kept out of the configuration", () => {
  const secret = "synthetic-smtp-pass";
  const { r, tmp, config } = amConfig({
    SMTP_HOST: "smtp.example.org", SMTP_PORT: "587", SMTP_USER: "alerts@example.org", SMTP_PASSWORD: secret,
    ALERT_EMAIL_CRITICAL: "ops@example.org,dg@example.org", ALERT_EMAIL_MINOR: "ops@example.org",
  });
  try {
    assert.equal(r.status, 0, r.stderr);
    assert.match(config, /smtp_smarthost: 'smtp\.example\.org:587'/);
    assert.match(config, /smtp_from: 'alerts@example\.org'/);
    assert.ok(!config.includes(secret), "password must not be in the configuration");
    assert.match(config, /smtp_auth_password_file:/);
    const pw = join(tmp, "smtp_password");
    assert.equal(readFileSync(pw, "utf8"), secret);
    if (process.platform !== "win32") assert.equal(statSync(pw).mode & 0o777, 0o600);
    // major defaults to the critical list, minor is its own list.
    assert.match(config, /- name: major\n {4}email_configs:\n {6}- to: 'ops@example\.org,dg@example\.org'/);
    assert.match(config, /- name: minor\n {4}email_configs:\n {6}- to: 'ops@example\.org'/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("alertmanager entrypoint: refuses missing recipients and unsafe values", () => {
  for (const env of [
    { SMTP_HOST: "smtp.example.org", SMTP_FROM: "a@example.org" },
    { SMTP_HOST: "smtp.example.org", SMTP_FROM: "a'b@example.org", ALERT_EMAIL_CRITICAL: "o@example.org" },
    { SMTP_HOST: "smtp.example.org", SMTP_FROM: "a@example.org", ALERT_EMAIL_CRITICAL: "o@example.org\nroute: x" },
    { ALERT_SMTP_SMARTHOST: "smtp.example.org", SMTP_FROM: "a@example.org", ALERT_EMAIL_CRITICAL: "o@example.org" },
    { ALERT_SMTP_REQUIRE_TLS: "yes" },
  ]) {
    const { r, tmp } = amConfig(env);
    rmSync(tmp, { recursive: true, force: true });
    assert.notEqual(r.status, 0, `must refuse ${JSON.stringify(env)}`);
  }
});

test("shell scripts parse with sh -n", () => {
  for (const s of ["render.sh", "prometheus/entrypoint.sh", "alertmanager/entrypoint.sh"]) {
    const r = spawnSync("sh", ["-n", join(dir, s)], { encoding: "utf8" });
    assert.equal(r.status, 0, `${s}: ${r.stderr}`);
  }
});
