import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import pg from "pg";
import PizZip from "pizzip";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Db, RequestContext, SessionUser } from "@mdp/db";
import {
  clientSections,
  createReport,
  getAiSettings,
  getReport,
  getRun,
  listRuns,
  listTemplates,
  previewPayloadFor,
  previewSection,
  processNextReportRun,
  putProvider,
  registerProviders,
  requestDrafts,
  requestRun,
  reviewSectionDraft,
  saveManualSection,
  setAiSettings,
  setProjectAi,
  type AiClient,
  type Part,
  type PreviewBlock,
} from "../src";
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
      // 0070 and later: lifecycle, batching, AI providers, data trust, report distribution, notifications, retention and
      // read-path columns are all needed by the report code and its demo.
      if ((n >= 1 && n <= 23) || (n >= 40 && n <= 61) || n >= 70) cpSync(join(MIGRATIONS_DIR, f), join(dir, f));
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
    expect(row("Enregistrements sans lieu résolu")).toContain("11");
    // Regions of origin, direction, transport: counts and shares of the capture.
    expect(row("Boeny")).toContain("13 203");
    expect(row("Boeny")).toContain("55 %");
    expect(row("Analamanga")).toContain("7 202");
    expect(row("Analamanga")).toContain("30 %");
    // Per site: entries and exits of the four monitoring points.
    const sites = lines.filter((l) => l.includes(" | ") && /^(Aéroport|Parcage Aranta|Port Be|Quai Orange)/i.test(l));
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
    expect(key).toMatchObject({ "Voyageurs observés": 34546, "Entretiens réalisés": 2709, Entrées: 24006, Sorties: 10540, "Points de suivi actifs": 4, "Doublons détectés": 14, "Enregistrements sans lieu résolu": 11 });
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

  // ------------------------------------------------------------------------------------------ Reports screen

  const textOf = (parts: Part[]) => parts.map((p) => p.text).join("").replace(/[\s\u202f\u00a0]+/g, " ");
  const computedOf = (parts: Part[]) => parts.filter((p) => p.computed).map((p) => p.text.replace(/[\s\u202f\u00a0]+/g, " "));
  const textBlocks = (blocks: PreviewBlock[]) => blocks.filter((b): b is Extract<PreviewBlock, { type: "text" }> => b.type === "text");

  async function screenReport(states: readonly string[] = ALL_STATES) {
    const tpl = (await listTemplates(db, cid, { activeOnly: true })).find((t) => t.format === "docx")!;
    const parameters = reportParametersSchema.parse({ period, states });
    const created = await createReport(db, ctx(analyst), { projectId: seed.projectId, templateId: tpl.id, title: "Screen", parameters });
    return getReport(db, cid, created.id);
  }

  it("lists the ten sections of the capture with their state", async () => {
    const report = await screenReport();
    const items = await clientSections(db, report);
    expect(items.map((s) => [s.title, s.kind])).toEqual([
      ["Aperçu", "generated"],
      ["Profil FMP - Aéroport Philbert Tsiranana", "generated"],
      ["Profil FMP - Parcage Aranta", "generated"],
      ["Profil FMP - Port international", "generated"],
      ["Profil FMP - Quai Orange", "generated"],
      ["Profil socio-démographique", "generated"],
      ["Profil santé", "generated"],
      ["Profil santé par FMP", "generated"],
      ["Méthodologie et limites", "template"],
      ["Remerciements", "manual"],
    ]);
  });

  it("preview of the Port Be section: the sentences of the mock-up, computed from the data, with the series of the site", async () => {
    const report = await screenReport();
    const p = await previewSection(db, report, "fmp_portbe");
    expect(p).toMatchObject({ index: 4, total: 10, footer: "4 / 10", kind: "generated", provisional: true, runningTitle: "Madagascar - Tableau de bord du suivi des mouvements de population" });
    expect(p.blocks[0]).toEqual({ type: "heading", text: "Profils des voyageurs et tendances de flux : Port international (Port Be)" });
    const texts = textBlocks(p.blocks);
    expect(textOf(texts[0]!.parts)).toBe("Présentation du FMP : Flux maritimes quittant Mahajanga vers les Comores puis les pays européens. Deux enquêteurs.");
    expect(texts[0]!.parts[0]).toMatchObject({ bold: true });
    expect(textOf(texts[1]!.parts)).toBe("Les flux entrants ont représenté 64 pour cent des mouvements observés dans le cadre de ce FMP, tandis que les flux sortants représentaient 36 pour cent.");
    expect(computedOf(texts[1]!.parts)).toEqual(["64 pour cent", "36 pour cent"]);
    expect(textOf(texts[2]!.parts)).toBe("Durant la même période, les principales régions de départ des voyageurs étaient Boeny (96 %), Melaky (3 %), Autres pays (1 %).");
    expect(computedOf(texts[2]!.parts)).toEqual(["96 %", "3 %", "1 %"]);
    const fig = p.blocks.find((b) => b.type === "figure") as Extract<PreviewBlock, { type: "figure"; kind: "line" }>;
    expect(fig.caption).toBe("Flux enregistrés au point d'entrée");
    expect(fig.series.map((s) => s.key)).toEqual(["entries", "exits"]);
    expect(fig.series[0]!.points).toHaveLength(93);
    expect(fig.series[0]!.points[0]).toMatchObject({ x: "2026-03-02" });
    expect(fig.series.map((s) => s.points.reduce((a, q) => a + (q.y ?? 0), 0))).toEqual([8157, 4649]);
    expect(p.aiDraft).toBeNull();
  });

  it("preview of the overview, socio-demographic, health and method sections", async () => {
    const report = await screenReport();
    const overview = await previewSection(db, report, "overview");
    const o = textBlocks(overview.blocks);
    expect(computedOf(o[1]!.parts)).toEqual(["entre le 2 mars et le 2 juin 2026", "quatre points d'entrée", "34 546 voyageurs", "2 709 personnes"]);
    const fig = overview.blocks.find((b) => b.type === "figure") as Extract<PreviewBlock, { type: "figure"; kind: "line" }>;
    expect(fig.series.map((s) => s.points.reduce((a, q) => a + (q.y ?? 0), 0))).toEqual([24006, 10540]);

    const socio = await previewSection(db, report, "sociodemographic");
    const sp = textBlocks(socio.blocks)[0]!;
    expect(textOf(sp.parts)).toContain("2 709 entretiens");
    expect(computedOf(sp.parts)).not.toContain("-");
    const bars = socio.blocks.find((b) => b.type === "figure") as Extract<PreviewBlock, { type: "figure"; kind: "bars" }>;
    expect(bars.bars).toHaveLength(6);
    expect(bars.bars[0]!.value).toBeGreaterThan(bars.bars[5]!.value);

    const health = await previewSection(db, report, "health");
    expect(computedOf(textBlocks(health.blocks)[0]!.parts)).toEqual(["38 %", "26 %", "72 %", "46 %"]);

    const perSite = await previewSection(db, report, "health_by_fmp");
    expect((perSite.blocks.find((b) => b.type === "figure") as Extract<PreviewBlock, { type: "figure"; kind: "bars" }>).bars).toHaveLength(4);

    const method = await previewSection(db, report, "methodology");
    expect(method.kind).toBe("template");
    const staff = textBlocks(method.blocks).find((b) => textOf(b.parts).includes("enquêteurs"))!;
    expect(computedOf(staff.parts)).toEqual(["6 enquêteurs et 1 superviseur"]);
  });

  it("the preview follows the states of the report: validated and published only is not provisional and smaller", async () => {
    const report = await screenReport(DEFAULT_EXPORTABLE_STATES);
    const p = await previewSection(db, report, "overview");
    expect(p.provisional).toBe(false);
    expect(computedOf(textBlocks(p.blocks)[1]!.parts)).not.toContain("34 546 voyageurs");
  });

  it("a section to be written keeps the text of a person; other sections refuse it", async () => {
    const report = await screenReport();
    const empty = await previewSection(db, report, "acknowledgements");
    expect(empty.kind).toBe("manual");
    expect(empty.blocks.at(-1)).toEqual({ type: "manual", body: "", savedAt: null });
    const saved = await saveManualSection(db, ctx(analyst), report, "acknowledgements", "Merci aux équipes de terrain.");
    const again = await previewSection(db, report, "acknowledgements");
    expect(again.blocks.at(-1)).toEqual({ type: "manual", body: "Merci aux équipes de terrain.", savedAt: saved.savedAt });
    await expect(saveManualSection(db, ctx(analyst), report, "overview", "x")).rejects.toMatchObject({ code: "section_not_manual" });
    await expect(previewSection(db, report, "nope")).rejects.toMatchObject({ code: "unknown_section" });
  });

  it("AI is off by default; it needs the administrator, a provider and the switch; the payload is aggregates only; drafts stay drafts", async () => {
    const report = await screenReport();
    const admin = await makeUser(db, cid, { roles: [{ role: "administrator" }] });
    const scope = { countryId: cid, projectId: seed.projectId, templateId: report.templateId, parameters: reportParametersSchema.parse(report.parameters) };
    expect(await getAiSettings(db, cid, seed.projectId)).toEqual({ allowed: false, enabled: false, provider: null, model: null });
    await expect(previewPayloadFor(db, scope)).rejects.toMatchObject({ code: "ai_disabled" });
    await expect(setAiSettings(db, ctx(analyst), seed.projectId, true)).rejects.toMatchObject({ code: "ai_disabled" });

    await putProvider(db, ctx(admin.user), { endpoint: "https://ai.example.test/v1/chat/completions", model: "model-x", protocol: "chat_completions", apiKey: "sk-synthetic-key-000000001234", timeoutSeconds: 30 });
    await setProjectAi(db, ctx(admin.user), seed.projectId, true);
    expect(await getAiSettings(db, cid, seed.projectId)).toEqual({ allowed: true, enabled: false, provider: "ai.example.test", model: "model-x" });
    await expect(previewPayloadFor(db, scope)).rejects.toMatchObject({ code: "ai_disabled" });
    expect(await setAiSettings(db, ctx(analyst), seed.projectId, true)).toMatchObject({ allowed: true, enabled: true });

    const preview = await previewPayloadFor(db, scope, ["overview"]);
    expect(preview.sections).toEqual(["overview"]);
    const sent = JSON.stringify(preview.payload);
    expect(sent).toContain("34546");
    expect(sent).not.toMatch(/kobo|submission|phone|email/i);
    await expect(previewPayloadFor(db, scope, ["acknowledgements"])).rejects.toMatchObject({ code: "unknown_section" });

    const ai: AiClient = { complete: async () => ({ text: JSON.stringify({ overview: "Le suivi couvre quatre points." }), usage: null, model: "model-x", attempts: 1, structured: true }) };
    const drafted = await requestDrafts(db, ctx(analyst), report.id, { sections: ["overview"] }, ai);
    expect(drafted.drafts[0]).toMatchObject({ sectionKey: "overview", status: "pending", isDraft: true });
    expect((await previewSection(db, report, "overview")).aiDraft).toMatchObject({ text: "Le suivi couvre quatre points.", status: "pending", model: "model-x" });
    await reviewSectionDraft(db, ctx(analyst), report.id, "overview", { action: "edit", text: "Quatre points sont suivis." });
    expect((await previewSection(db, report, "overview")).aiDraft).toMatchObject({ text: "Quatre points sont suivis.", status: "edited" });
    await reviewSectionDraft(db, ctx(analyst), report.id, "overview", { action: "reject" });
    expect((await previewSection(db, report, "overview")).aiDraft).toBeNull();
    expect(await setAiSettings(db, ctx(analyst), seed.projectId, false)).toMatchObject({ enabled: false });
  });

  it("Word: the ten sections are in the file, text only, with the computed figures and the human section marked", async () => {
    const { run } = await generate("docx", ALL_STATES);
    const lines = docxLines(run.file as Buffer);
    const titles = lines.filter((l) => /^\d+\. /.test(l));
    expect(titles).toEqual([
      "1. Aperçu",
      "2. Profil FMP - Aéroport Philbert Tsiranana",
      "3. Profil FMP - Parcage Aranta",
      "4. Profil FMP - Port international",
      "5. Profil FMP - Quai Orange",
      "6. Profil socio-démographique",
      "7. Profil santé",
      "8. Profil santé par FMP",
      "9. Méthodologie et limites",
      "10. Remerciements",
    ]);
    const text = lines.join("\n");
    expect(text).toContain("Les flux entrants ont représenté 64 pour cent des mouvements observés");
    expect(text).toContain("Boeny (96 %), Melaky (3 %), Autres pays (1 %)");
    expect(text).toContain("(Section à rédiger par la mission.)");
    expect(text).toContain("Entrées : 8 157");
    expect(text).not.toMatch(/[{}]/);
  });

  it("Word: native charts for the figures of the sections and for the annexes, in French formats", async () => {
    const { run } = await generate("docx", ALL_STATES);
    const zip = new PizZip(run.file as Buffer);
    const charts = Object.keys(zip.files).filter((n) => /^word\/charts\/chart\d+\.xml$/.test(n));
    // Five daily lines (overview and the four sites), three bar figures, the regions of origin and the transport modes.
    expect(charts.length).toBeGreaterThanOrEqual(8);
    const xml = charts.map((n) => zip.file(n)!.asText()).join("\n");
    expect(xml).toContain("<c:lineChart>");
    expect(xml).toContain("<c:barChart>");
    expect(xml).toContain("<c:pieChart>");
    expect(xml).toContain("<c:v>Boeny</c:v>");
    expect(xml).toContain("[$-40C]");
    const doc = zip.file("word/document.xml")!.asText();
    expect(doc.match(/<w:drawing>/g)).toHaveLength(charts.length);
    expect(doc).not.toContain("__MDP_CHART");
    expect(run.warnings).toEqual([{ code: "provisional_data" }]);
  });

  it("validated and published data only is the default and gives smaller figures, without the provisional flag", async () => {
    const { run } = await generate("docx", DEFAULT_EXPORTABLE_STATES);
    expect(run.warnings).toEqual([]);
    expect(run.dataState).toMatchObject({ provisional: false });
    // Traceability (ADR-0019): the validated and published lots behind the figures, each with the fingerprint of its
    // composition, which is the one frozen at validation.
    const used = (run.dataState as { datasets: { code: string; state: string; sha256: string; snapshotSha256: string | null }[] }).datasets;
    expect(used.length).toBeGreaterThan(0);
    expect(used.every((d) => ["validated", "published"].includes(d.state) && /^[0-9a-f]{64}$/.test(d.sha256) && d.snapshotSha256 === d.sha256)).toBe(true);
    expect(used.map((d) => d.code)).toEqual([...used.map((d) => d.code)].sort());
    const text = docxLines(run.file as Buffer).join("\n");
    expect(text).not.toContain("34 546");
    expect(text).not.toContain("Données provisoires");
  });
});
