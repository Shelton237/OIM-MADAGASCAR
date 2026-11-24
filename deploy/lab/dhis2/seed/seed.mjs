// Imports the SYNTHETIC laboratory metadata (seed/metadata.json) into the local DHIS2 laboratory and checks the result.
//
//   node deploy/lab/dhis2/seed/seed.mjs
//   node deploy/lab/dhis2/seed/seed.mjs --expect-no-create   # second run: fails if anything is created
//
// Idempotent: fixed identifiers + importStrategy=CREATE_AND_UPDATE, a second run updates and creates nothing.
// Refuses any URL other than the local laboratory (seed/lib.mjs, assertLabUrl). Exit code 1 on any import error.
// Variables: DHIS2_LAB_URL (http://127.0.0.1:8080), DHIS2_LAB_ADMIN_USER / DHIS2_LAB_ADMIN_PASSWORD (DHIS2 factory
// account by default), DHIS2_LAB_SERVICE_PASSWORD (required: written by init-env.mjs in deploy/lab/dhis2/.env).

import { call, labSettings, loadMetadata, readImportReport, SERVICE_USERNAME } from "./lib.mjs";

async function main() {
  const lab = labSettings();
  if (!lab.service.password) {
    throw new Error("DHIS2_LAB_SERVICE_PASSWORD is not set: run node deploy/lab/dhis2/seed/init-env.mjs (or export it)");
  }
  const info = await call(lab.baseUrl, lab.admin, "GET", "/api/system/info");
  if (info.status !== 200) throw new Error(`GET /api/system/info answered ${info.status}: is the laboratory up and are the admin credentials right?`);
  console.log(`laboratory ${lab.baseUrl}: DHIS2 ${info.json?.version ?? "?"} (revision ${info.json?.revision ?? "?"})`);

  const metadata = loadMetadata(lab.service.password);
  // Imported type by type, in dependency order: a failure names the type at fault, and DHIS2 2.41 rejects a single
  // payload where data set elements point back to a data set of the same payload (Hibernate "transient" data set).
  const phases = [
    ["organisationUnitLevels", "organisationUnits"],
    ["dataElements"],
    ["userRoles", "users", "userGroups"],
    ["dataSets"], // shared with the import user group, which must exist first
  ];
  const total = { created: 0, updated: 0, deleted: 0, ignored: 0, total: 0 };
  for (const types of phases) {
    const part = {};
    for (const t of types) if (metadata[t]) part[t] = metadata[t];
    if (part.dataSets) {
      part.dataSets = part.dataSets.map((d) => ({ ...d, dataSetElements: (d.dataSetElements ?? []).map(({ dataElement }) => ({ dataElement })) }));
    }
    if (!Object.keys(part).length) continue;
    const res = await call(lab.baseUrl, lab.admin, "POST", "/api/metadata?importStrategy=CREATE_AND_UPDATE&atomicMode=ALL&identifier=UID", part);
    const report = readImportReport(res.json);
    console.log(`metadata import [${types.join(", ")}]: HTTP ${res.status}, status ${report.status}, ${JSON.stringify(report.stats)}`);
    if (res.status >= 300 || !["OK", "SUCCESS"].includes(report.status) || report.errors.length || report.stats.ignored > 0) {
      for (const e of report.errors.slice(0, 50)) console.error(`  - ${e}`);
      if (!report.errors.length) console.error(`  body: ${(res.json ? JSON.stringify(res.json) : res.text).slice(0, 4000)}`);
      throw new Error(`metadata import failed (${types.join(", ")})`);
    }
    for (const k of Object.keys(total)) total[k] += report.stats[k];
  }
  console.log(`metadata import total: ${JSON.stringify(total)}`);
  // Data elements are imported before the data sets that hold them: the cached elements still have no data set, and
  // every data value is then refused with E7644 ("does not conform to the open periods of associated data sets"),
  // observed on 2.41.1. Clearing the application cache makes DHIS2 reload the associations.
  const cleared = await call(lab.baseUrl, lab.admin, "POST", "/api/maintenance/cacheClear");
  if (cleared.status >= 300) throw new Error(`cache clear answered ${cleared.status}`);
  console.log("  application cache cleared");
  // The factory admin account of a blank DHIS2 has no organisation unit, so it can neither read the laboratory values
  // nor clean them up: attach it to the laboratory root (capture and data view), once.
  const root = metadata.organisationUnits.find((u) => !u.parent)?.id;
  const adminMe = await call(lab.baseUrl, lab.admin, "GET", "/api/me?fields=id,organisationUnits[id],dataViewOrganisationUnits[id]");
  if (adminMe.status !== 200 || !adminMe.json?.id) throw new Error(`GET /api/me answered ${adminMe.status}`);
  const ops = [];
  if (!(adminMe.json.organisationUnits ?? []).some((u) => u.id === root)) ops.push({ op: "add", path: "/organisationUnits/-", value: { id: root } });
  if (!(adminMe.json.dataViewOrganisationUnits ?? []).some((u) => u.id === root)) ops.push({ op: "add", path: "/dataViewOrganisationUnits/-", value: { id: root } });
  if (ops.length) {
    const patched = await call(lab.baseUrl, lab.admin, "PATCH", `/api/users/${adminMe.json.id}`, ops, { contentType: "application/json-patch+json" });
    if (patched.status >= 300) throw new Error(`attaching the admin account to the laboratory root answered ${patched.status} ${patched.json?.message ?? patched.text}`);
    console.log("  admin account attached to the laboratory root unit");
  }
  // --expect-no-create: proves idempotence on a second run (everything already exists, nothing is created).
  if (process.argv.includes("--expect-no-create") && total.created > 0) {
    throw new Error(`second run created ${total.created} object(s): the seed is not idempotent`);
  }

  // Checks: the objects exist, the service account logs in and sees its organisation unit.
  const ds = metadata.dataSets.map((d) => d.id);
  const found = await call(lab.baseUrl, lab.admin, "GET", `/api/dataSets?filter=id:in:[${ds.join(",")}]&fields=id,code,periodType,expiryDays,dataSetElements~size,organisationUnits~size&paging=false`);
  const sets = found.json?.dataSets ?? [];
  if (sets.length !== ds.length) throw new Error(`expected ${ds.length} data sets, found ${sets.length}`);
  for (const s of sets) console.log(`  data set ${s.code} ${s.id}: ${s.periodType}, expiryDays ${s.expiryDays}, ${s.dataSetElements} elements, ${s.organisationUnits} units`);
  const ous = await call(lab.baseUrl, lab.admin, "GET", "/api/organisationUnits?fields=id&paging=false&filter=description:like:Synthetic%20laboratory");
  console.log(`  organisation units: ${(ous.json?.organisationUnits ?? []).length} (expected ${metadata.organisationUnits.length})`);
  if ((ous.json?.organisationUnits ?? []).length !== metadata.organisationUnits.length) throw new Error("organisation unit count mismatch");

  const me = await call(lab.baseUrl, { username: SERVICE_USERNAME, password: lab.service.password }, "GET", "/api/me?fields=username,organisationUnits[code]");
  if (me.status !== 200 || me.json?.username !== SERVICE_USERNAME) throw new Error(`service account ${SERVICE_USERNAME} cannot log in (HTTP ${me.status})`);
  console.log(`  service account ${SERVICE_USERNAME}: login ok, units ${(me.json.organisationUnits ?? []).map((o) => o.code).join(",")}`);
  console.log("seed ok (synthetic laboratory metadata, fictitious identifiers)");
}

main().catch((err) => {
  console.error(`seed failed: ${err.message}`);
  process.exit(1);
});
