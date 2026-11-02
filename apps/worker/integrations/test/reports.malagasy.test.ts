import ExcelJS from "exceljs";
import PizZip from "pizzip";
import { describe, expect, it } from "vitest";
import { REPORT_LOCALES, reportParametersSchema, toReportLocale } from "@mdp/shared";
import {
  axisDates,
  buildAiPayload,
  buildRenderModel,
  buildSystemPrompt,
  ChartRegistry,
  checkDraftNumbers,
  countFormat,
  DEFAULT_CHART_STYLE,
  formatNumber,
  formatSignedPercent,
  INTL_DATE_LOCALE,
  INTL_NUMBER_LOCALE,
  inspectTemplate,
  mailLocaleOf,
  mailMessages,
  OFFICE_LANG,
  percentSign,
  renderDocx,
  renderPptx,
  renderXlsx,
  reportMessages,
  resolveTemplateCharts,
  sampleTemplateDocx,
  sampleTemplatePptx,
  type Catalog,
  type RenderModel,
} from "../src";
import { dashboardValues, docxText, FakeIndicatorProvider, FakeReportProvider, makeDocx, makePptx, makeXlsx, PERIOD, pptxText } from "./fixtures";

/**
 * Deliverables in Malagasy (ADR-0030): the fixed texts of the files, the number and date formats and the AI drafting
 * follow `parameters.locale = "mg"`, while e-mails and the interface stay in French or English.
 */

const params = reportParametersSchema.parse({ period: PERIOD, locale: "mg" });
const spaces = (s: unknown) => String(s).replace(/[\u202f\u00a0]/g, " ");

async function mgModel(states: ("validated" | "published" | "provisional")[] = [...params.states]): Promise<RenderModel> {
  const provisional = states.includes("provisional");
  const result = await new FakeIndicatorProvider(dashboardValues(provisional ? "provisional" : "validated")).getValues({ states });
  const fake = new FakeReportProvider();
  const series = await fake.getSeries({ indicatorCodes: ["arrivals"] });
  return buildRenderModel({
    title: "Tatitra isan-kerinandro",
    versionNo: 1,
    project: { name: "Flow monitoring", code: "FMP" },
    parameters: { ...params, states },
    result,
    drafts: [{ id: "1", sectionKey: "summary", text: "Nitombo ny fifamoivoizana.", status: "accepted" }],
    includePendingDrafts: false,
    alerts: fake.alerts,
    indicatorKinds: { arrivals: "count", departures: "count", share_women: "ratio" },
    dailySeries: { arrivals: series.series[0]!.points },
  });
}

async function withCharts(model: RenderModel, template: Buffer, format: "docx" | "xlsx" | "pptx"): Promise<RenderModel> {
  const tags = (await inspectTemplate(format, template)).filter((p) => p.kind === "chart").map((p) => p.name);
  const fake = new FakeReportProvider();
  const resolved = await resolveTemplateCharts({
    tags,
    data: model.data,
    parameters: { ...params, locale: model.locale },
    style: DEFAULT_CHART_STYLE,
    registry: new ChartRegistry(model.charts),
    series: (codes) => fake.getSeries({ indicatorCodes: codes }),
  });
  for (const t of resolved) model.knownTags.add(t);
  return model;
}

describe("report messages in three languages", () => {
  it("define the same keys, of the same kind, in French, English and Malagasy", () => {
    const shape = (locale: (typeof REPORT_LOCALES)[number]) => {
      const m = reportMessages(locale) as unknown as Record<string, unknown>;
      return Object.keys(m)
        .sort()
        .map((k) => {
          const v = m[k];
          return `${k}:${Array.isArray(v) ? `array(${v.length})` : typeof v === "object" && v ? `keys(${Object.keys(v as object).sort().join("|")})` : typeof v}`;
        });
    };
    expect(shape("mg")).toEqual(shape("fr"));
    expect(shape("en")).toEqual(shape("fr"));
  });

  it("have no empty text and distinct wordings per language", () => {
    for (const locale of REPORT_LOCALES) {
      const m = reportMessages(locale);
      const texts = [m.draftPending, m.draftReviewed, m.notice, m.manualPending, m.perCent, ...m.numberWords, m.staff(3, 2), m.labelValue("A", "1"), m.chartNoData, m.chartOther, m.chartTotals, m.shareOf("1", "2"), m.draftStamp, m.chartCategory, m.chartDate, m.chartSheet(1), m.chartSheetNote("S"), ...Object.values(m.severity), ...Object.values(m.alertStatus), m.periodRange("a", "b")];
      expect(texts.every((t) => t.trim().length > 0), locale).toBe(true);
    }
    expect(reportMessages("mg").notice).not.toBe(reportMessages("fr").notice);
    expect(reportMessages("mg").draftStamp).toBe("VOLAVOLA - angona vonjimaika, mbola tsy nohamarinina");
    expect(reportMessages("mg").staff(3, 2)).toBe("mpanadihady 3 sy mpanara-maso 2");
    expect(reportMessages("mg").numberWords[12]).toBe("roa ambin'ny folo");
    // Unknown or legacy values fall back to French, never throw.
    expect(reportMessages("de")).toBe(reportMessages("fr"));
    expect(toReportLocale(undefined)).toBe("fr");
  });

  it("keep the e-mails in French or English: a Malagasy report is announced in French", () => {
    expect(mailLocaleOf("mg")).toBe("fr");
    expect(mailLocaleOf("en")).toBe("en");
    expect(mailMessages("mg").greeting).toBe("Bonjour,");
    expect(mailMessages("mg").fileLanguage("malagasy")).toBe("Langue du document : malagasy.");
    expect(mailMessages("en").fileLanguage("Malagasy")).toBe("Language of the document: Malagasy.");
  });
});

describe("numbers and dates in Malagasy", () => {
  it("writes numbers with the French conventions of the Malagasy administration (fr-MG), dates with Malagasy month names (mg)", () => {
    expect(INTL_NUMBER_LOCALE.mg).toBe("fr-MG");
    expect(INTL_DATE_LOCALE.mg).toBe("mg-MG");
    // Node's ICU knows both; this is what the fallback note of docs/api/integrations.md relies on.
    expect(Intl.NumberFormat.supportedLocalesOf(["fr-MG"])).toEqual(["fr-MG"]);
    expect(Intl.DateTimeFormat.supportedLocalesOf(["mg-MG"])).toEqual(["mg-MG"]);
    expect(spaces(formatNumber(1234567.891, "mg"))).toBe("1 234 567,89");
    expect(spaces(formatSignedPercent(12.5, "mg"))).toBe("+12,5 %");
    expect(spaces(formatSignedPercent(12.5, "en"))).toBe("+12.5%");
    expect(percentSign("mg")).toBe("\u00a0%");
    expect(axisDates(["2026-03-02", "2026-03-03"], "mg")).toEqual(["02/03", "03/03"]);
    const long = new Intl.DateTimeFormat(INTL_DATE_LOCALE.mg, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    expect(long.format(new Date("2026-03-02T00:00:00Z"))).toBe("2 Martsa 2026");
    expect(long.format(new Date("2026-08-15T00:00:00Z"))).toBe("15 Aogositra 2026");
    // Excel number formats: French LCID, the same grouping as the text.
    expect(countFormat([1, 2], "mg")).toBe("[$-40C]#,##0");
    expect(OFFICE_LANG.mg).toBe("mg-MG");
  });
});

describe("files generated in Malagasy", () => {
  it("fills a Word file with the Malagasy notice, draft mark and alert labels, byte identical across runs", async () => {
    const template = makeDocx(["{report.title} - {period.label}", "{data.notice}", "{ai.summary}", "{#alerts}{alert_indicator} {alert_severity} {alert_status};{/alerts}", "Arrivals: {ind.arrivals} (n = {ind.arrivals.n})"]);
    const m = await mgModel(["validated", "provisional"]);
    const a = renderDocx(template, m);
    await new Promise((r) => setTimeout(r, 1100));
    const b = renderDocx(template, m);
    expect(a.file.equals(b.file)).toBe(true);
    const text = spaces(docxText(a.file));
    expect(text).toContain("Angona vonjimaika : misy angona mbola tsy nohamarinina");
    expect(text).toContain("[Volavola IA - efa nojerena] Nitombo ny fifamoivoizana.");
    expect(text).toMatch(/Arrivals (Mafy|Fampitandremana) (Misokatra|Noraisina|Voavaha);/);
    expect(text).not.toContain("Données provisoires");
    expect(a.missing).toEqual([]);
  });

  it("stamps every slide of a provisional deck in Malagasy and tags the runs mg-MG", async () => {
    const template = makePptx();
    const out = renderPptx(template, await withCharts(await mgModel(["validated", "provisional"]), template, "pptx"));
    expect(pptxText(out.file).match(/VOLAVOLA - angona vonjimaika, mbola tsy nohamarinina/g)).toHaveLength(3);
    const slide1 = new PizZip(out.file).file("ppt/slides/slide1.xml")!.asText();
    expect(slide1).toContain('lang="mg-MG"');
  });

  it("names the Excel chart sheets and headers in Malagasy", async () => {
    const template = await makeXlsx([["{project.name}", "{chart.bar.arrivals}"]]);
    const model = await withCharts(await mgModel(), template, "xlsx");
    const out = await renderXlsx(template, model);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(out.file as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Annex", "Kisary 1"]);
    expect(wb.getWorksheet("Annex")!.getCell("B1").value).toBe("Kisary : jereo ny takelaka « Kisary 1 »");
    expect(wb.getWorksheet("Kisary 1")!.getCell("A4").value).toBe("Sokajy");
  });

  it("generates the sample templates in Malagasy, deterministic, with the document language set", () => {
    const catalog: Catalog = {
      locale: "mg",
      indicatorsKnown: true,
      indicators: [{ code: "arrivals", label: "Tonga", unit: "olona", kind: "count" }],
      groups: [
        { key: "meta", items: [{ tag: "project.name", snippet: "{project.name}", label: "Anaran'ny tetikasa" }] },
        { key: "indicators", items: [{ tag: "ind.arrivals", snippet: "{ind.arrivals}", label: "Tonga : sanda" }] },
        { key: "loops", items: [{ tag: "site_table", snippet: "{#site_table}{geo_name} | {ind.arrivals}; {/site_table}", label: "Tabilao" }] },
        { key: "charts", items: [{ tag: "chart.bar.arrivals", snippet: "{chart.bar.arrivals}", label: "Tsanganana" }] },
        { key: "alerts", items: [{ tag: "alerts", snippet: "{#alerts}{alert_indicator}{/alerts}", label: "Fampitandremana" }] },
      ],
    };
    const docx = sampleTemplateDocx(catalog);
    expect(sampleTemplateDocx(catalog).equals(docx)).toBe(true);
    const text = docxText(docx);
    expect(text).toContain("Modely ohatra - saha rehetra azo ampiasaina");
    expect(text).toContain("Anaran'ny tetikasa");
    expect(text).toContain("Fampahalalana ankapobeny");
    expect(new PizZip(docx).file("word/styles.xml")!.asText()).toContain('w:lang w:val="mg-MG"');
    const pptx = sampleTemplatePptx(catalog);
    expect(sampleTemplatePptx(catalog).equals(pptx)).toBe(true);
    const slides = pptxText(pptx);
    expect(slides).toContain("Modely ohatra PowerPoint");
    expect(slides).toContain("Tabilao {tab}");
    expect(slides).toContain("/ andro (");
    expect(slides).toContain("Hamafiny");
    expect(new PizZip(pptx).file("ppt/presentation.xml")!.asText()).toContain('lang="mg-MG"');
  });
});

describe("AI drafting in Malagasy", () => {
  it("imposes Malagasy in an institutional register, with the Malagasy context and style examples", () => {
    const prompt = buildSystemPrompt("mg", ["summary"], {
      fr: "Public : bailleurs.",
      mg: "Mpamatsy vola sy mpiara-miombon'antoka.",
      examples: { mg: "Nandritra ny vanim-potoana, nijanona ho marin-toerana ny fifamoivoizana.", fr: "Au cours de la période, les flux sont restés stables." },
    });
    expect(prompt).toMatch(/Rédige intégralement en malagasy/);
    expect(prompt).toMatch(/registre institutionnel/);
    expect(prompt).toContain("Mpamatsy vola sy mpiara-miombon'antoka.");
    expect(prompt).not.toContain("Public : bailleurs.");
    expect(prompt).toContain("Nandritra ny vanim-potoana, nijanona ho marin-toerana ny fifamoivoizana.");
    expect(prompt).not.toContain("Au cours de la période");
    expect(prompt).toContain("summary");
    // Without a Malagasy context, the French one is used; examples never cross languages.
    const fallback = buildSystemPrompt("mg", ["a"], { fr: "Contexte FR", examples: { fr: "Exemple FR" } });
    expect(fallback).toContain("Contexte FR");
    expect(fallback).not.toContain("Exemple FR");
    // French and English drafts name their language too, so the provider never answers in the language of the instructions.
    expect(buildSystemPrompt("fr", ["a"], null)).toMatch(/Rédige en français/);
    expect(buildSystemPrompt("en", ["a"], null)).toMatch(/Write in English/);
  });

  it("builds and accepts a Malagasy payload whose instructions stay in French, and checks the numbers of the draft", () => {
    const v = (indicatorCode: string, geographyCode: string, value: number | null) => ({ indicatorCode, geographyCode, geographyName: geographyCode, periodStart: PERIOD.start, periodEnd: PERIOD.end, value, dataState: "validated" as const });
    const result = { indicators: [{ code: "arrivals", label: "Tonga", unit: "olona" }], values: [v("arrivals", "*", 34546), v("arrivals", "Boeny", 1234.5)], dataAsOf: "x", batchIds: [] };
    const payload = buildAiPayload({ parameters: { ...params, geographyCodes: undefined, indicatorCodes: undefined }, result, sectionKeys: ["summary"], minCellSize: 5 });
    expect(payload.locale).toBe("mg");
    expect(payload.sections[0]!.instruction).toMatch(/uniquement à partir des chiffres agrégés/);
    // A draft written with the Malagasy (French-style) number conventions: payload values pass, others are flagged.
    const text = "Nahatratra 34 546 ny tonga, ka 1 234,5 tany Boeny. Tombanana ho 40 000 eo ho eo ny totaliny.";
    expect(checkDraftNumbers(text, payload).unverifiedNumbers).toEqual(["40 000"]);
  });
});
