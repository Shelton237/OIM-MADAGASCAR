import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import pg from "pg";
import PizZip from "pizzip";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Db, RequestContext, SessionUser } from "@mdp/db";
import { createReport, getRun, listRuns, listTemplates, processNextReportRun, registerProviders, requestRun } from "../src";
import { DATASET_STATES, DEFAULT_EXPORTABLE_STATES, reportParametersSchema } from "@mdp/shared";
import { resetDemo, seedDemo, type SeedSummary } from "../../../../packages/db/scripts/demo/seed";
import { MIGRATIONS_DIR, migrateUp } from "../../../../packages/db/src/migrate";
import { rebuildProject } from "../../analytics/src/compute";
import { createAnalyticsProviders } from "../../analytics/src/providers";
import { closeDb, describeDb, ensureCountry, makeUser, openDb, TEST_URL } from "../../../../packages/db/test/helpers";

async function freshSchema(url: string): Promise<void> {
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  } finally {
    await admin.end();
  }
  const dir = mkdtempSync(join(tmpdir(), "mdp-demo-report-mig-"));
  try {
    mkdirSync(dir, { recursive: true });
    for (const f of readdirSync(MIGRATIONS_DIR)) {
      const n = Number(f.slice(0, 4));
      if ((n >= 1 && n <= 23) || (n >= 40 && n <= 61)) cpSync(join(MIGRATIONS_DIR, f), join(dir, f));
    }
    await migrateUp(url, dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Plain text of a DOCX: one line per table row (cells joined by " | ") and per paragraph, spaces normalised (French number formats use narrow no-break spaces). */
function docxLines(buf: Buffer): string[] {
  const xml = new PizZip(buf).file("word/document.xml")!.asText();
  const clean = (s: string) =>
    s
      .replace(/&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      .replace(/[\s\u202f\u00a0]+/g, " ")
      .trim();
  const text = (frag: string) => clean([...frag.matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(""));
  const rows = [...xml.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map((r) => [...r[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((c) => text(c[0])).join(" | "));
  const rest = xml.replace(/<w:tr[ >][\s\S]*?<\/w:tr>/g, "");
  const paragraphs = [...rest.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((p) => text(p[0]));
  return [...paragraphs, ...rows];
}

/**
 * The demonstration report templates filled from the demonstration data set through the real providers (no stand-in):
 * the figures of the file are the figures of the dashboard capture.
 */
describeDb("demonstration report templates filled with the demonstration figures", () => {
  let db: Db;
  let client: pg.Client;
  let seed: SeedSummary;
  let cid: string;
  let analyst: SessionUser;
  const ctx = (u: SessionUser): RequestContext => ({ actor: u, ip: "203.0.113.7", requestId: "req-demo-report" });
  const ALL_STATES = DATASET_STATES.filter((s) => s !== "ingested" && s !== "rejected");
  const period = { start: "2026-03-02", end: "2026-06-02", label: "Round 1", type: "custom" as const };

  beforeAll(async () => {
    await freshSchema(TEST_URL as string);
    db = openDb();
    client = new pg.Client({ connectionString: TEST_URL });
    await client.connect();
    cid = await ensureCountry(db, "MG");
    seed = await seedDemo(client);
    await rebuildProject(db, seed.projectId);
    analyst = await (await makeUser(db, cid, { roles: [{ role: "country_analyst", projectId: seed.projectId }] })).user;
    registerProviders(createAnalyticsProviders(db));
  });
  afterAll(async () => {
    await resetDemo(client).catch(() => undefined);
    await client.end();
    await closeDb(db);
  });

  async function generate(format: "docx" | "xlsx", states: readonly string[]) {
    const templates = await listTemplates(db, cid, { activeOnly: true });
    const tpl = templates.find((t) => t.format === format && t.name.includes("Mpox"));
    expect(tpl, `demonstration ${format} template listed`).toBeDefined();
    const parameters = reportParametersSchema.parse({ period, states });
    const report = await createReport(db, ctx(analyst), { projectId: seed.projectId, templateId: tpl!.id, title: `Test ${format}`, parameters });
    const queued = await requestRun(db, ctx(analyst), report.id, {});
    expect(await processNextReportRun(db)).toBe(queued.id);
    const run = await getRun(db, report.id, queued.id);
    expect(run.error).toBeNull();
    expect(run.status).toBe("succeeded");
    return { run, report };
  }

  it("lists the two templates with their named fields", async () => {
    const templates = await listTemplates(db, cid, { activeOnly: true });
    expect(templates.map((t) => t.format).sort()).toEqual(["docx", "xlsx"]);
    expect(seed.reportTemplates).toBe(2);
  });

  it("Word: every figure of the demonstration is in the file (all states, flagged provisional)", async () => {
    const { run, report } = await generate("docx", ALL_STATES);
    const lines = docxLines(run.file as Buffer);
    const text = lines.join("\n");
    expect(text).toContain("Rapport de surveillance - Mpox, points d'entrée");
    expect(text).toContain("Données de démonstration, fictives");
    expect(text).toContain("Analyse (à rédiger)");
    expect(text).toContain("Période : Round 1 (du 2026-03-02 au 2026-06-02)");
    expect(text).toContain("Surveillance Mpox - points d'entrée (démo)");
    expect(text).toContain("Données provisoires");
    // No placeholder left, no empty value.
    expect(text).not.toMatch(/[{}]/);
    expect(run.warnings).toEqual([{ code: "provisional_data" }]);

    const row = (label: string) => lines.find((l) => l.startsWith(label));
    expect(row("Voyageurs observés")).toContain("34 546");
    expect(row("Entretiens réalisés")).toContain("2 709");
    expect(row("Entrées")).toContain("24 006");
    expect(row("Sorties")).toContain("10 540");
    expect(row("Points de suivi actifs")).toContain("4");
    expect(row("Complétude")).toContain("97,8");
    expect(row("Promptitude")).toContain("91,2");
    expect(row("Doublons détectés")).toContain("14");
    expect(row("Lieux non résolus")).toContain("11");
    // Regions of origin, direction, transport: counts and shares of the capture.
    expect(row("Boeny")).toContain("13 203");
    expect(row("Boeny")).toContain("55 %");
    expect(row("Analamanga")).toContain("7 202");
    expect(row("Analamanga")).toContain("30 %");
    // Per site: entries and exits of the four monitoring points.
    const sites = lines.filter((l) => /Aéroport|Aranta|Port Be|Quai Orange/i.test(l) && /\d/.test(l));
    expect(sites).toHaveLength(4);
    const find = (re: RegExp) => sites.find((l) => re.test(l))!;
    expect(find(/Aéroport/i)).toContain("3 959");
    expect(find(/Aéroport/i)).toContain("2 905");
    expect(find(/Aranta/i)).toContain("11 247");
    expect(find(/Port Be/i)).toContain("8 157");
    expect(find(/Quai Orange/i)).toContain("643");

    expect(run.dataState).toMatchObject({ provisional: true });
    expect((await listRuns(db, report.id)).map((r) => r.versionNo)).toEqual([1]);
  });

  it("Excel: the cells hold the figures as numbers", async () => {
    const { run } = await generate("xlsx", ALL_STATES);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(run.file as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Chiffres clés", "Sites", "Origines", "Direction et transport"]);

    const rowsOf = (name: string) => {
      const out: (string | number | null)[][] = [];
      wb.getWorksheet(name)!.eachRow((r) => out.push((r.values as unknown[]).slice(1).map((v) => (v === undefined ? null : (v as string | number)))));
      return out;
    };
    const key = Object.fromEntries(rowsOf("Chiffres clés").filter((r) => typeof r[1] === "number").map((r) => [String(r[0]), r[1] as number]));
    expect(key).toMatchObject({ "Voyageurs observés": 34546, "Entretiens réalisés": 2709, Entrées: 24006, Sorties: 10540, "Points de suivi actifs": 4, "Doublons détectés": 14, "Lieux non résolus": 11 });
    expect(key["Complétude"]).toBeCloseTo(97.8, 1);
    expect(key["Promptitude (moins de 24 h)"]).toBeCloseTo(91.2, 1);

    const sites = rowsOf("Sites").filter((r) => typeof r[1] === "number");
    expect(sites).toHaveLength(4);
    const site = (re: RegExp) => sites.find((r) => re.test(String(r[0])))!;
    expect([site(/Aéroport/i)[2], site(/Aéroport/i)[3]]).toEqual([3959, 2905]);
    expect(site(/Aranta/i)[2]).toBe(11247);
    expect(site(/Port Be/i)[2]).toBe(8157);
    expect(site(/Quai Orange/i)[2]).toBe(643);
    expect(sites.reduce((a, r) => a + (r[1] as number), 0)).toBe(34546);

    const origins = Object.fromEntries(rowsOf("Origines").filter((r) => typeof r[1] === "number").map((r) => [String(r[0]), r[1] as number]));
    expect(origins).toMatchObject({ Boeny: 13203, Analamanga: 7202, Diana: 1681, Melaky: 721 });
    expect(Object.values(origins).reduce((a, v) => a + v, 0)).toBe(24006);

    const flows = rowsOf("Direction et transport").filter((r) => typeof r[1] === "number");
    expect(flows.length).toBeGreaterThanOrEqual(6);
    const cells = JSON.stringify(rowsOf("Direction et transport"));
    expect(cells).not.toContain("{");
  });

  it("validated and published data only is the default and gives smaller figures, without the provisional flag", async () => {
    const { run } = await generate("docx", DEFAULT_EXPORTABLE_STATES);
    expect(run.warnings).toEqual([]);
    expect(run.dataState).toMatchObject({ provisional: false });
    const text = docxLines(run.file as Buffer).join("\n");
    expect(text).not.toContain("34 546");
    expect(text).not.toContain("Données provisoires");
  });
});
