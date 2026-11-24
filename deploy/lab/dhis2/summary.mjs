// Markdown summary of a laboratory run (GitHub step summary): vitest JSON report + evidence file of the lab tests.
//
//   node deploy/lab/dhis2/summary.mjs <vitest.json> <evidence.json>
//
// Missing files are reported as such: a run without results is never shown as green.

import { existsSync, readFileSync } from "node:fs";

const [reportFile, evidenceFile] = process.argv.slice(2);
const read = (f) => (f && existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null);
const report = read(reportFile);
const evidence = read(evidenceFile);
const out = ["## Laboratoire DHIS2 (niveau « lab », données synthétiques)", ""];

if (evidence) {
  out.push(`- DHIS2 : ${evidence.dhis2Version ?? "?"} · image : ${evidence.image ?? "?"} · commit : ${evidence.commit ?? "?"} · exécution : ${evidence.runAt ?? "?"}`);
  out.push(`- Niveau de preuve : **${evidence.level}** (instance DHIS2 de laboratoire, jamais l'instance nationale)`, "");
}
if (!report) {
  out.push("**Aucun rapport de tests** : les tests du laboratoire n'ont pas produit de résultat (voir le journal du job).");
} else {
  const tests = (report.testResults ?? []).flatMap((f) => f.assertionResults ?? []);
  const passed = tests.filter((t) => t.status === "passed").length;
  const failed = tests.filter((t) => t.status === "failed").length;
  const skipped = tests.length - passed - failed;
  out.push(`**${passed} réussi(s), ${failed} en échec, ${skipped} ignoré(s)** sur ${tests.length}.`, "", "| Test | Résultat |", "|---|---|");
  for (const t of tests) out.push(`| ${t.title.replace(/\|/g, "/")} | ${t.status === "passed" ? "réussi" : t.status === "failed" ? "**ÉCHEC**" : t.status} |`);
  if (tests.length === 0) out.push("| (aucun test exécuté : DHIS2_LAB_URL ou DATABASE_URL_TEST absent ?) | - |");
}
if (evidence?.records?.length) {
  out.push("", "### Preuves par scénario", "", "| Scénario | Statut MDP | Détail |", "|---|---|---|");
  for (const r of evidence.records) out.push(`| ${r.scenario} | ${r.jobStatus ?? "-"} | ${JSON.stringify(r.details ?? {}).replace(/\|/g, "/").slice(0, 300)} |`);
}
console.log(out.join("\n"));
