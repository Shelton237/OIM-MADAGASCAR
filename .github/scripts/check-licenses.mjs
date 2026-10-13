// Reads `pnpm --recursive licenses list --prod --json` from a file, writes a report
// (JSON + Markdown) and exits 1 when a production dependency uses a
// GPL, AGPL or SSPL license (R-CT-4). LGPL is reported as a warning.
// Usage: node check-licenses.mjs <input.json> <output-dir>
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const [input, outDir] = process.argv.slice(2);
if (!input || !outDir) {
  console.error("usage: check-licenses.mjs <input.json> <output-dir>");
  process.exit(2);
}

const data = JSON.parse(readFileSync(input, "utf8"));
const PERMISSIVE = /^(MIT|MIT-0|ISC|BSD(-[23]-Clause)?|Apache-2\.0|0BSD|BlueOak-1\.0\.0|Unlicense|CC0-1\.0|CC-BY-4\.0|Python-2\.0|Zlib)$/i;
const FORBIDDEN = /(^|[^L])GPL|AGPL|SSPL/i;
const WEAK = /LGPL|MPL|EPL|CDDL/i;

const rows = [];
for (const [license, pkgs] of Object.entries(data)) {
  for (const p of pkgs) {
    const versions = Array.isArray(p.versions) ? p.versions.join(", ") : p.version ?? "";
    rows.push({ license, name: p.name, versions });
  }
}

const classify = (license) => {
  if (FORBIDDEN.test(license)) return "forbidden";
  if (WEAK.test(license)) return "review";
  // SPDX expressions: every OR/AND member must be permissive to auto-pass.
  const parts = license.replace(/[()]/g, "").split(/\s+(?:OR|AND)\s+/i);
  if (parts.every((x) => PERMISSIVE.test(x.trim()))) return "ok";
  return "review";
};

const classified = rows.map((r) => ({ ...r, status: classify(r.license) }));
if (!classified.length) {
  console.error("No production dependencies found: run pnpm --recursive licenses list --prod --json from the workspace root.");
  process.exit(1);
}
const count = (s) => classified.filter((r) => r.status === s).length;
const forbidden = classified.filter((r) => r.status === "forbidden");
const review = classified.filter((r) => r.status === "review");

// An OR expression offering a permissive alternative is not blocking.
const blocking = forbidden.filter((r) => {
  if (!/\sOR\s/i.test(r.license)) return true;
  const alts = r.license.replace(/[()]/g, "").split(/\s+OR\s+/i);
  return !alts.some((a) => PERMISSIVE.test(a.trim()));
});

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "licenses.json"), JSON.stringify(classified, null, 2));

const table = (list) =>
  ["| Package | Version(s) | License |", "|---|---|---|", ...list.map((r) => `| ${r.name} | ${r.versions} | ${r.license} |`)].join("\n");

const md = [
  "# Production dependency licenses",
  "",
  `Total: ${classified.length} - permissive: ${count("ok")} - to review: ${review.length} - forbidden: ${forbidden.length}`,
  "",
  "## Forbidden (GPL / AGPL / SSPL)",
  blocking.length ? table(blocking) : "None.",
  "",
  "## To review (weak copyleft or unrecognised)",
  review.length ? table(review) : "None.",
  "",
  "## All dependencies",
  table(classified),
  "",
].join("\n");
writeFileSync(join(outDir, "licenses.md"), md);

if (process.env.GITHUB_STEP_SUMMARY) {
  writeFileSync(process.env.GITHUB_STEP_SUMMARY, md.split("## All dependencies")[0], { flag: "a" });
}

if (blocking.length) {
  console.error(`Forbidden licenses found in production dependencies:`);
  for (const r of blocking) console.error(` - ${r.name}@${r.versions}: ${r.license}`);
  process.exit(1);
}
console.log(`License check passed (${classified.length} packages, ${review.length} to review).`);
