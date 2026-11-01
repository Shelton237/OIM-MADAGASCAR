// node --test scripts/audit-check.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluate, formatReport, readAdvisories, readExceptions } from "./audit-check.mjs";

const legacy = {
  actions: [],
  advisories: {
    1095000: {
      id: 1095000,
      github_advisory_id: "GHSA-aaaa-bbbb-cccc",
      module_name: "foo",
      severity: "high",
      title: "Foo RCE",
      url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc",
      patched_versions: ">=1.0.1",
      findings: [{ version: "1.0.0", paths: ["apps/web>foo"] }],
    },
    2: { id: 2, github_advisory_id: "GHSA-dddd-eeee-ffff", module_name: "bar", severity: "moderate", title: "Bar", url: "" },
    3: { id: 3, github_advisory_id: "GHSA-gggg-hhhh-iiii", module_name: "baz", severity: "critical", title: "Baz", url: "" },
  },
  metadata: { vulnerabilities: { high: 1, moderate: 1, critical: 1 } },
};

test("reads the legacy advisories map and the npm v7 vulnerabilities map", () => {
  const a = readAdvisories(legacy);
  assert.equal(a.length, 3);
  assert.deepEqual(a.map((x) => x.id).sort(), ["GHSA-aaaa-bbbb-cccc", "GHSA-dddd-eeee-ffff", "GHSA-gggg-hhhh-iiii"]);
  const v7 = readAdvisories({
    vulnerabilities: {
      foo: { name: "foo", severity: "high", via: [{ source: 1, name: "foo", title: "x", url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc", severity: "high" }, "bar"], fixAvailable: true },
    },
  });
  assert.equal(v7.length, 1);
  assert.equal(v7[0].id, "GHSA-aaaa-bbbb-cccc");
  assert.deepEqual(readAdvisories({}), []);
});

test("blocks high and critical advisories that are not excepted, ignores moderate ones", () => {
  const r = evaluate(readAdvisories(legacy), [], "2026-11-01");
  assert.equal(r.ok, false);
  assert.deepEqual(r.blocking.map((a) => a.id).sort(), ["GHSA-aaaa-bbbb-cccc", "GHSA-gggg-hhhh-iiii"]);
  assert.match(formatReport(r, 3), /BLOCKED/);
  assert.match(formatReport(r, 3), /Foo RCE/);
});

test("applies a dated exception by GHSA id or numeric id, and fails once it expired", () => {
  const exceptions = readExceptions({
    exceptions: [
      { id: "GHSA-aaaa-bbbb-cccc", package: "foo", reason: "to be handled via Dependabot PR #99", expires: "2026-12-01" },
      { id: "3", reason: "not reachable: server-side only, no untrusted input", expires: "2026-11-15" },
    ],
  });
  const fresh = evaluate(readAdvisories(legacy), exceptions, "2026-11-01");
  assert.equal(fresh.ok, true);
  assert.equal(fresh.excepted.length, 2);
  assert.match(formatReport(fresh, 3), /OK/);

  const later = evaluate(readAdvisories(legacy), exceptions, "2026-11-20");
  assert.equal(later.ok, false);
  assert.deepEqual(later.expired.map((e) => e.advisory.id), ["GHSA-gggg-hhhh-iiii"]);
  assert.match(formatReport(later, 3), /Expired exceptions/);
});

test("reports exceptions that match nothing any more", () => {
  const exceptions = readExceptions({ exceptions: [{ id: "GHSA-zzzz-zzzz-zzzz", reason: "fixed upstream long ago", expires: "2027-01-01" }] });
  const r = evaluate(readAdvisories(legacy), exceptions, "2026-11-01");
  assert.equal(r.unused.length, 1);
  assert.match(formatReport(r, 3), /matching no advisory/);
});

test("refuses a malformed exceptions file", () => {
  assert.throws(() => readExceptions({}), /exceptions/);
  assert.throws(() => readExceptions({ exceptions: [{ id: "oops", reason: "long enough reason", expires: "2026-12-01" }] }), /GHSA/);
  assert.throws(() => readExceptions({ exceptions: [{ id: "GHSA-aaaa-bbbb-cccc", reason: "short", expires: "2026-12-01" }] }), /reason/);
  assert.throws(() => readExceptions({ exceptions: [{ id: "GHSA-aaaa-bbbb-cccc", reason: "long enough reason", expires: "01/12/2026" }] }), /expires/);
  assert.throws(() => readExceptions({ exceptions: [{ id: "GHSA-aaaa-bbbb-cccc", reason: "long enough reason", expires: "2026-13-45" }] }), /expires/);
});
