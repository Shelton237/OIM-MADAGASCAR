// Offline checks of the laboratory scripts and metadata (no DHIS2 needed): node --test deploy/lab/dhis2/seed/

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildMetadata, render, unitCode } from "./generate-metadata.mjs";
import { assertLabUrl, generatePassword, labUid, loadMetadata, METADATA_FILE, readImportReport, UID_PATTERN } from "./lib.mjs";

test("metadata.json is the output of generate-metadata.mjs", () => {
  assert.equal(readFileSync(METADATA_FILE, "utf8"), render());
});

test("every identifier is a well-formed, unique, laboratory uid", () => {
  const m = buildMetadata();
  const ids = Object.values(m).filter(Array.isArray).flat().map((o) => o.id);
  assert.ok(ids.length > 40);
  for (const id of ids) assert.match(id, UID_PATTERN);
  for (const id of ids) assert.ok(id.startsWith("L"), id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(labUid("ou:MG-BOENY"), labUid("ou:MG-BOENY"));
});

test("every reference points to an object of the file", () => {
  const m = buildMetadata();
  const ids = new Set(Object.values(m).filter(Array.isArray).flat().map((o) => o.id));
  const refs = [];
  for (const o of m.organisationUnits) if (o.parent) refs.push(o.parent.id);
  for (const ds of m.dataSets) {
    for (const e of ds.dataSetElements) refs.push(e.dataElement.id, e.dataSet.id);
    for (const u of ds.organisationUnits) refs.push(u.id);
    for (const g of Object.keys(ds.sharing.userGroups)) refs.push(g);
  }
  for (const u of m.users) refs.push(...u.userRoles.map((r) => r.id), ...u.organisationUnits.map((r) => r.id));
  for (const g of m.userGroups) refs.push(...g.users.map((r) => r.id));
  for (const r of refs) assert.ok(ids.has(r), `dangling reference ${r}`);
});

test("organisation unit codes follow the demonstration codes, names fit DHIS2 limits", () => {
  const m = buildMetadata();
  const codes = m.organisationUnits.map((o) => o.code);
  for (const c of ["MG", "MG-BOENY", "MG-MAHAJANGA-I", "MG-AMORON-I-MANIA", "MG-AUTRES-PAYS", "MG-NOSY-BE", "DEMO-MGJ-PORTBE"]) assert.ok(codes.includes(c), c);
  assert.equal(unitCode("Amoron'i Mania"), "MG-AMORON-I-MANIA");
  for (const o of m.organisationUnits) assert.ok(o.shortName.length <= 50 && o.name.length <= 230);
  assert.deepEqual(m.dataElements.map((d) => d.code).filter((c) => !c.startsWith("locked_")).sort(), ["entries", "exits", "interviews", "observed"]);
  assert.deepEqual(m.dataElements.map((d) => d.code).filter((c) => c.startsWith("locked_")).sort(), ["locked_entries", "locked_exits", "locked_interviews", "locked_observed"]);
  const shortNames = [...m.dataElements, ...m.dataSets].map((o) => o.shortName);
  assert.equal(new Set(shortNames).size, shortNames.length);
});

test("the service account has minimal rights and no stored password", () => {
  const raw = JSON.parse(readFileSync(METADATA_FILE, "utf8"));
  assert.equal(raw.users.length, 1);
  assert.equal(raw.users[0].password, "__SERVICE_PASSWORD__");
  assert.deepEqual(raw.userRoles[0].authorities.sort(), ["F_DATAVALUE_ADD", "F_DATAVALUE_DELETE"]);
  for (const ds of raw.dataSets) assert.equal(ds.sharing.public, "--------");
  const injected = loadMetadata("Lab-Example-1!");
  assert.equal(injected.users[0].password, "Lab-Example-1!");
  assert.equal(injected._laboratory, undefined);
});

test("only the local laboratory is accepted", () => {
  assert.equal(assertLabUrl("http://127.0.0.1:8080", {}).port, "8080");
  assert.ok(assertLabUrl("http://localhost:8080", {}));
  assert.throws(() => assertLabUrl("https://dhis2.example.org", {}), /only talk to a local laboratory/);
  assert.throws(() => assertLabUrl("http://admin:district@127.0.0.1:8080", {}), /credentials/);
  assert.throws(() => assertLabUrl("ftp://127.0.0.1", {}), /scheme/);
  assert.ok(assertLabUrl("http://lab-box:8080", { DHIS2_LAB_ALLOWED_HOSTS: "lab-box" }));
});

test("generated passwords meet the DHIS2 password policy", () => {
  for (let i = 0; i < 20; i++) {
    const p = generatePassword();
    assert.ok(p.length >= 8 && /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p) && /[^A-Za-z0-9]/.test(p));
  }
});

test("import reports are read in both formats", () => {
  const modern = readImportReport({ status: "OK", response: { status: "OK", stats: { created: 3, updated: 0, deleted: 0, ignored: 0, total: 3 }, typeReports: [] } });
  assert.deepEqual(modern, { status: "OK", stats: { created: 3, updated: 0, deleted: 0, ignored: 0, total: 3 }, errors: [] });
  const failed = readImportReport({
    status: "ERROR",
    response: { status: "ERROR", stats: { ignored: 1 }, typeReports: [{ klass: "org.hisp.dhis.dataset.DataSet", objectReports: [{ errorReports: [{ message: "Invalid reference" }] }] }] },
  });
  assert.equal(failed.status, "ERROR");
  assert.deepEqual(failed.errors, ["DataSet: Invalid reference"]);
});
