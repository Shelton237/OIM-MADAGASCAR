#!/usr/bin/env node
/**
 * Writes the dated acceptance record of a Playwright run (docs/qa/recettes/<version>-<date>.md) from the JSON report
 * produced by `pnpm e2e` (apps/web/playwright-report/results.json). Pure Node, no dependency.
 *
 *   node scripts/e2e-summary.mjs [--input <results.json>] [--version X.Y.Z] [--date AAAA-MM-JJ] [--out <file.md>]
 *                                [--commit <sha>] [--run-url <url>] [--environment <text>]
 *
 * Defaults: input apps/web/playwright-report/results.json, version of the root package.json, today's date (UTC),
 * output docs/qa/recettes/<version>-<date>.md, commit and run URL from the GitHub Actions variables when present.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const STATUS_LABEL = { expected: "Réussi", unexpected: "Échec", flaky: "Instable (réussi après reprise)", skipped: "Ignoré" };

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      out[key] = next;
      i++;
    } else out[key] = "true";
  }
  return out;
}

/** Flattens the nested suites of the Playwright JSON reporter into one row per test case. */
export function flatten(report) {
  const rows = [];
  const walk = (suite, parents) => {
    const file = suite.file ?? parents.file;
    const titles = suite.title && suite.title !== suite.file ? [...parents.titles, suite.title] : parents.titles;
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const results = t.results ?? [];
        const last = results[results.length - 1];
        const error = results.find((r) => r.status !== "passed" && r.status !== "skipped")?.error;
        rows.push({
          file: file ?? "",
          project: t.projectName ?? "",
          title: [...titles, spec.title].join(" › "),
          status: t.status ?? (last ? last.status : "skipped"),
          attempts: results.length,
          durationMs: results.reduce((sum, r) => sum + (r.duration ?? 0), 0),
          error: error ? String(error.message ?? "").split("\n")[0].slice(0, 300) : null,
        });
      }
    }
    for (const child of suite.suites ?? []) walk(child, { file, titles });
  };
  for (const suite of report.suites ?? []) walk(suite, { file: suite.file, titles: [] });
  return rows;
}

function fmtDuration(ms) {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

function escapeCell(text) {
  return String(text ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/** Builds the Markdown record. `meta`: { version, date, commit, runUrl, environment }. */
export function summarize(report, meta) {
  const rows = flatten(report);
  const stats = report.stats ?? {};
  const counts = { expected: 0, unexpected: 0, flaky: 0, skipped: 0 };
  for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const verdict = counts.unexpected > 0 ? "ÉCHEC" : "RÉUSSITE";
  const byFile = new Map();
  for (const r of rows) {
    if (!byFile.has(r.file)) byFile.set(r.file, []);
    byFile.get(r.file).push(r);
  }
  const lines = [];
  lines.push(`# Recette E2E - version ${meta.version} - ${meta.date}`);
  lines.push("");
  lines.push("Campagne automatisée Playwright (`docs/qa/recette-e2e.md`) sur le jeu de démonstration synthétique, Chromium.");
  lines.push("");
  lines.push("| Élément | Valeur |");
  lines.push("|---|---|");
  lines.push(`| Verdict | **${verdict}** |`);
  lines.push(`| Version | ${meta.version} |`);
  lines.push(`| Date | ${meta.date} |`);
  if (meta.commit) lines.push(`| Commit | \`${meta.commit}\` |`);
  if (meta.runUrl) lines.push(`| Exécution | ${meta.runUrl} |`);
  if (meta.environment) lines.push(`| Environnement | ${escapeCell(meta.environment)} |`);
  if (stats.startTime) lines.push(`| Début | ${stats.startTime} |`);
  if (stats.duration !== undefined) lines.push(`| Durée totale | ${fmtDuration(stats.duration)} |`);
  lines.push(`| Scénarios | ${rows.length} : ${counts.expected} réussis, ${counts.unexpected} en échec, ${counts.flaky} instables, ${counts.skipped} ignorés |`);
  lines.push("");
  lines.push("## Résultats par fichier");
  lines.push("");
  for (const [file, list] of [...byFile.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`### ${file || "(sans fichier)"}`);
    lines.push("");
    lines.push("| Scénario | Résultat | Durée | Tentatives |");
    lines.push("|---|---|---|---|");
    for (const r of list) {
      lines.push(`| ${escapeCell(r.title)} | ${STATUS_LABEL[r.status] ?? r.status} | ${fmtDuration(r.durationMs)} | ${r.attempts} |`);
    }
    lines.push("");
  }
  const failures = rows.filter((r) => r.status === "unexpected");
  lines.push("## Échecs");
  lines.push("");
  if (failures.length === 0) lines.push("Aucun.");
  else for (const f of failures) lines.push(`- **${escapeCell(f.file)}** › ${escapeCell(f.title)} : ${escapeCell(f.error ?? "voir le rapport HTML")}`);
  lines.push("");
  const skipped = rows.filter((r) => r.status === "skipped");
  if (skipped.length) {
    lines.push("## Scénarios ignorés");
    lines.push("");
    for (const s of skipped) lines.push(`- ${escapeCell(s.file)} › ${escapeCell(s.title)}`);
    lines.push("");
  }
  lines.push("Captures, traces et vidéos des échecs : artefact `playwright-report` de l'exécution (conservé 14 jours), ou `pnpm --filter @mdp/web e2e:report` en local.");
  lines.push("");
  return { markdown: lines.join("\n"), counts, verdict, total: rows.length };
}

function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = resolve(here, "..");
  const args = parseArgs(process.argv.slice(2));
  const input = resolve(root, args.input ?? "apps/web/playwright-report/results.json");
  if (!existsSync(input)) {
    console.error(`Playwright JSON report not found: ${input} (run pnpm e2e first)`);
    process.exit(2);
  }
  const report = JSON.parse(readFileSync(input, "utf8"));
  const version = args.version ?? JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  const date = args.date ?? new Date().toISOString().slice(0, 10);
  const commit = args.commit ?? process.env.GITHUB_SHA ?? "";
  const runUrl =
    args["run-url"] ??
    (process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : "");
  const environment = args.environment ?? (process.env.CI ? "CI GitHub Actions (PostGIS de service, données de démonstration)" : "poste local");
  const out = resolve(root, args.out ?? join("docs", "qa", "recettes", `${version}-${date}.md`));
  const { markdown, counts, verdict, total } = summarize(report, { version, date, commit: commit.slice(0, 12), runUrl, environment });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, markdown);
  console.log(`${verdict}: ${total} scénarios (${counts.expected} réussis, ${counts.unexpected} en échec, ${counts.flaky} instables, ${counts.skipped} ignorés) -> ${relative(root, out)}`);
  if (counts.unexpected > 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
