// Removes what the tests wrote in the DHIS2 laboratory: every data value of the laboratory data sets.
//
//   node deploy/lab/dhis2/seed/reset.mjs              # data values of the laboratory data sets
//   node deploy/lab/dhis2/seed/reset.mjs --metadata   # also deletes the laboratory metadata (seed again afterwards)
//
// Full reset (database included): docker compose -f deploy/lab/dhis2/docker-compose.yml down -v (README.md).
// Refuses any URL other than the local laboratory, and refuses to run when the laboratory data set is absent (the
// instance is then not a seeded laboratory).

import { call, labSettings, loadMetadata, readImportReport } from "./lib.mjs";

async function main() {
  const lab = labSettings();
  const metadata = loadMetadata();
  const sets = metadata.dataSets.map((d) => d.id);
  const root = metadata.organisationUnits.find((o) => !o.parent);

  const probe = await call(lab.baseUrl, lab.admin, "GET", `/api/dataSets/${sets[0]}?fields=id,code`);
  if (probe.status !== 200 || probe.json?.code !== metadata.dataSets[0].code) {
    throw new Error(`laboratory data set ${sets[0]} not found (HTTP ${probe.status}): not a seeded laboratory, nothing done`);
  }

  const qs = new URLSearchParams({ orgUnit: root.id, children: "true", startDate: "2000-01-01", endDate: "2099-12-31" });
  for (const id of sets) qs.append("dataSet", id);
  const read = await call(lab.baseUrl, lab.admin, "GET", `/api/dataValueSets?${qs}`);
  if (read.status !== 200) throw new Error(`reading the laboratory values failed (HTTP ${read.status})`);
  const values = read.json?.dataValues ?? [];
  if (values.length) {
    const del = await call(lab.baseUrl, lab.admin, "POST", "/api/dataValueSets?importStrategy=DELETE&async=false", {
      dataValues: values.map(({ dataElement, period, orgUnit, categoryOptionCombo, attributeOptionCombo }) => ({ dataElement, period, orgUnit, categoryOptionCombo, attributeOptionCombo })),
    });
    console.log(`deleted data values: HTTP ${del.status}, ${JSON.stringify(del.json?.response?.importCount ?? del.json?.importCount ?? {})}`);
    if (del.status >= 300) throw new Error("deleting the laboratory values failed");
  } else {
    console.log("no data value in the laboratory data sets");
  }
  // Soft-deleted values are purged so that the next run starts from an empty table.
  const purge = await call(lab.baseUrl, lab.admin, "POST", "/api/maintenance?softDeletedDataValueRemoval=true");
  console.log(`maintenance softDeletedDataValueRemoval: HTTP ${purge.status}`);

  if (process.argv.includes("--metadata")) {
    const res = await call(lab.baseUrl, lab.admin, "POST", "/api/metadata?importStrategy=DELETE&atomicMode=NONE&identifier=UID", metadata);
    const report = readImportReport(res.json);
    console.log(`metadata delete: HTTP ${res.status}, status ${report.status}, ${JSON.stringify(report.stats)}`);
    for (const e of report.errors.slice(0, 20)) console.error(`  - ${e}`);
  }
  console.log("reset done");
}

main().catch((err) => {
  console.error(`reset failed: ${err.message}`);
  process.exit(1);
});
