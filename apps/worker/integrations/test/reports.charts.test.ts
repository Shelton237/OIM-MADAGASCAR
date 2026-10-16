import ExcelJS from "exceljs";
import PizZip from "pizzip";
import { describe, expect, it } from "vitest";
import { reportParametersSchema } from "@mdp/shared";
import {
  buildRenderModel,
  ChartRegistry,
  checkPlaceholders,
  DEFAULT_CHART_STYLE,
  docSections,
  inspectTemplate,
  parseChartTag,
  previousPeriod,
  readChartStyle,
  renderDocx,
  renderXlsx,
  resolveTemplateCharts,
  chartFallbackText,
  sampleTemplateDocx,
  type Catalog,
  type RenderModel,
  type SectionPreview,
} from "../src";
import { docxText, FakeIndicatorProvider, FakeReportProvider, makeDocx, makeXlsx, PERIOD, sampleValues } from "./fixtures";

const params = reportParametersSchema.parse({ period: PERIOD });
const spaces = (s: unknown) => String(s).replace(/[\u202f\u00a0]/g, " ");

async function modelWith(over: Partial<Parameters<typeof buildRenderModel>[0]> = {}, locale: "fr" | "en" = "fr"): Promise<RenderModel> {
  const result = await new FakeIndicatorProvider(sampleValues("validated")).getValues({ states: params.states });
  return buildRenderModel({
    title: "Weekly report",
    versionNo: 1,
    project: { name: "Flow monitoring", code: "FMP" },
    parameters: { ...params, locale },
    result,
    drafts: [],
    includePendingDrafts: false,
    ...over,
  });
}

/** Resolves the chart tags of a template the way the generation does. */
async function withCharts(model: RenderModel, template: Buffer, format: "docx" | "xlsx" = "docx") {
  const tags = (await inspectTemplate(format, template)).filter((p) => p.kind === "chart").map((p) => p.name);
  const fake = new FakeReportProvider();
  const resolved = await resolveTemplateCharts({
    tags,
    data: model.data,
    parameters: params,
    style: DEFAULT_CHART_STYLE,
    registry: new ChartRegistry(model.charts),
    series: (codes) => fake.getSeries({ indicatorCodes: codes }),
  });
  for (const t of resolved) model.knownTags.add(t);
  return model;
}

describe("chart placeholders", () => {
  it("parses the chart grammar and says why a tag is not a chart", () => {
    expect(parseChartTag("chart.line.entries+exits@DEMO-SITE")).toEqual({
      ok: true,
      ref: { tag: "chart.line.entries+exits@DEMO-SITE", kind: "line", source: "auto", codes: ["entries", "exits"], site: "DEMO-SITE" },
    });
    expect(parseChartTag("chart.donut.by_cat.origin")).toMatchObject({ ok: true, ref: { kind: "donut", source: "by_cat", codes: ["origin"] } });
    expect(parseChartTag("chart.pie.a+b")).toMatchObject({ ok: true, ref: { kind: "pie", codes: ["a", "b"] } });
    expect(parseChartTag("chart.pie.a+a")).toEqual({ ok: false, reason: "duplicate_series" });
    expect(parseChartTag("chart.bar.a+b+c+d+e+f+g")).toEqual({ ok: false, reason: "too_many_series" });
    expect(parseChartTag("chart.line.by_geo.a")).toEqual({ ok: false, reason: "line_source" });
    expect(parseChartTag("chart.bar.a@SITE")).toEqual({ ok: false, reason: "site_not_supported" });
    expect(parseChartTag("chart.line.a+b+c+d+e+f+g")).toEqual({ ok: false, reason: "too_many_series" });
    expect(parseChartTag("chart.area.a")).toEqual({ ok: false, reason: "syntax" });
  });

  it("reads the project palette, with defaults for what is missing or invalid", () => {
    expect(readChartStyle(null)).toEqual(DEFAULT_CHART_STYLE);
    expect(readChartStyle({ reports: { charts: { palette: ["#112233", "aabbcc"], text: "000000" } } })).toMatchObject({ palette: ["112233", "AABBCC"], text: "000000", grid: DEFAULT_CHART_STYLE.grid });
    expect(readChartStyle({ reports: { charts: { palette: ["red"] } } })).toEqual(DEFAULT_CHART_STYLE);
  });

  it("writes native Word charts (DrawingML parts, embedded data), deterministically", async () => {
    const template = makeDocx(["Flows: {chart.line.arrivals}", "{chart.bar.arrivals}", "{chart.pie.by_cat.origin}", "{report.title}"]);
    const kinds = Object.fromEntries((await inspectTemplate("docx", template)).map((p) => [p.name, p.kind]));
    expect(kinds["chart.line.arrivals"]).toBe("chart");
    const model = await withCharts(await modelWith(), template);
    expect(model.charts.map((c) => c.kind)).toEqual(["bar", "line"]);
    const a = renderDocx(template, model);
    const b = renderDocx(template, model);
    expect(a.file.equals(b.file)).toBe(true);
    expect(a.missing).toEqual([]);

    const zip = new PizZip(a.file);
    const names = Object.keys(zip.files).filter((n) => !zip.files[n]!.dir);
    expect(names).toEqual(expect.arrayContaining(["word/charts/chart1.xml", "word/charts/chart2.xml", "word/charts/_rels/chart1.xml.rels", "word/embeddings/mdp-chart-1.xlsx"]));
    const doc = zip.file("word/document.xml")!.asText();
    expect(doc.match(/<w:drawing>/g)).toHaveLength(2);
    expect(doc).toContain('xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"');
    expect(doc).not.toContain("__MDP_CHART");
    expect(zip.file("word/_rels/document.xml.rels")!.asText()).toContain('Target="charts/chart1.xml"');
    expect(zip.file("[Content_Types].xml")!.asText()).toContain('PartName="/word/charts/chart2.xml"');
    const charts = [zip.file("word/charts/chart1.xml")!.asText(), zip.file("word/charts/chart2.xml")!.asText()].join("\n");
    expect(charts).toContain("<c:lineChart>");
    expect(charts).toContain('<c:barDir val="bar"/>');
    expect(charts).toContain("<c:v>Analamanga</c:v>");
    // French number format whatever the language of Office, colours of the palette.
    expect(charts).toContain("[$-40C]#,##0");
    expect(charts).toContain(`<a:srgbClr val="${DEFAULT_CHART_STYLE.palette[0]}"/>`);
    // A chart without data says so instead of drawing an empty frame.
    expect(docxText(a.file)).toContain("(Aucune donnée pour ce graphique.)");
    // Charts are numbered in document order (line, then bars). The embedded workbook holds the same figures (Word "Edit data").
    expect(zip.file("word/charts/chart1.xml")!.asText()).toContain("<c:lineChart>");
    const embedded = new PizZip(zip.file("word/embeddings/mdp-chart-2.xlsx")!.asUint8Array());
    const sheet = embedded.file("xl/worksheets/sheet1.xml")!.asText();
    expect(sheet).toContain('<c r="A2" t="inlineStr"><is><t xml:space="preserve">Atsimo-Andrefana</t></is></c><c r="B2"><v>634.5</v></c>');
    expect(zip.file("word/charts/chart2.xml")!.asText()).toContain("<c:f>Sheet1!$B$2:$B$3</c:f>");
  });

  it("writes the figures as a small table when a chart cannot be built", async () => {
    const template = makeDocx(["Flows: {chart.line.arrivals}", "{chart.bar.arrivals}"]);
    const model = await modelWith();
    const tags = (await inspectTemplate("docx", template)).filter((p) => p.kind === "chart").map((p) => p.name);
    const resolved = await resolveTemplateCharts({
      tags,
      data: model.data,
      parameters: params,
      style: DEFAULT_CHART_STYLE,
      registry: new ChartRegistry(model.charts),
      series: async () => {
        throw new Error("series provider unavailable");
      },
    });
    expect(resolved).toEqual(["chart.bar.arrivals", "chart.line.arrivals"]);
    // The bar chart still works; the line chart falls back to "label : value" lines of the period slices.
    expect(model.charts.map((c) => c.kind)).toEqual(["bar"]);
    expect(spaces(model.data["chart.line.arrivals"])).toContain("Arrivals");
    expect(String(model.data["chart.line.arrivals"])).not.toContain("__MDP_CHART");
    for (const t of resolved) model.knownTags.add(t);
    const out = renderDocx(template, model);
    expect(out.missing).toEqual([]);
    expect(new PizZip(out.file).file("word/charts/chart1.xml")).not.toBeNull();
    expect(new PizZip(out.file).file("word/charts/chart2.xml")).toBeNull();
    expect(chartFallbackText({ "ind.x.label": "X", "series.x": [{ period_start: "2026-01-05", value_raw: 1200 }] }, { kind: "line", codes: ["x"] }, "en")).toBe("X 2026-01-05: 1,200");
    expect(chartFallbackText({}, { kind: "bar", codes: ["x"], source: "auto" }, "fr")).toBe("(Aucune donnée pour ce graphique.)");
  });

  it("gives Excel a data sheet per chart (exceljs cannot draw charts)", async () => {
    const template = await makeXlsx([["{project.name}", "{chart.bar.arrivals}"]]);
    const model = await withCharts(await modelWith(), template, "xlsx");
    const out = await renderXlsx(template, model);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(out.file as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Annex", "Graphique 1"]);
    expect(wb.getWorksheet("Annex")!.getCell("B1").value).toBe("Graphique : voir l'onglet « Graphique 1 »");
    const data = wb.getWorksheet("Graphique 1")!;
    expect(data.getCell("A1").value).toBe("Arrivals");
    expect(data.getCell("A4").value).toBe("Catégorie");
    expect([data.getCell("A5").value, data.getCell("B5").value]).toEqual(["Atsimo-Andrefana", 634.5]);
    expect(out.missing).toEqual([]);
  });
});

describe("previous period (N-1) and alerts", () => {
  it("computes the previous period of a week, a month, a quarter and a round", () => {
    expect(previousPeriod(PERIOD)).toEqual({ start: "2025-12-29", end: "2026-01-04", label: "2026-W01", type: "weekly" });
    expect(previousPeriod({ start: "2026-03-01", end: "2026-03-31", label: "2026-03", type: "monthly" })).toMatchObject({ start: "2026-02-01", end: "2026-02-28", label: "2026-02" });
    expect(previousPeriod({ start: "2026-04-01", end: "2026-06-30", label: "T2", type: "quarterly" })).toMatchObject({ start: "2026-01-01", end: "2026-03-31", label: "2026-Q1" });
    expect(previousPeriod({ start: "2026-03-02", end: "2026-06-02", label: "Round 1", type: "custom" })).toMatchObject({ start: "2025-11-29", end: "2026-03-01" });
  });

  it("fills .prev, .delta and .delta_pct from the values of the previous period", async () => {
    const before = sampleValues("validated").map((v) => (v.indicatorCode === "arrivals" && v.geographyCode === "*" ? { ...v, value: 1100 } : v));
    const prevResult = await new FakeIndicatorProvider(before).getValues({ states: params.states });
    const fr = await modelWith({ previous: { period: previousPeriod(PERIOD), result: prevResult } });
    expect(spaces(fr.data["ind.arrivals.prev"])).toBe("1 100");
    expect(spaces(fr.data["ind.arrivals.delta"])).toBe("+134,5");
    expect(fr.data["ind.arrivals.delta.raw"]).toBe(134.5);
    expect(spaces(fr.data["ind.arrivals.delta_pct"])).toBe("+12,2 %");
    // {ind.CODE.deltaPct} is the documented name, delta_pct its alias.
    expect(fr.data["ind.arrivals.deltaPct"]).toBe(fr.data["ind.arrivals.delta_pct"]);
    expect(fr.data["period.prev.label"]).toBe("2026-W01");
    // Same value both periods: no sign; an indicator absent from the previous period: "-".
    expect(fr.data["ind.share_women.delta"]).toBe("0");
    const en = await modelWith({ previous: { period: previousPeriod(PERIOD), result: { ...prevResult, values: [] } } }, "en");
    expect(en.data["ind.arrivals.prev"]).toBe("-");
    expect(en.data["ind.arrivals.delta_pct"]).toBe("-");
  });

  it("lists the alerts of the period in the language of the report", async () => {
    const alerts = await new FakeReportProvider().getAlerts();
    const fr = await modelWith({ alerts });
    expect(fr.data["alerts.count"]).toBe("1");
    expect(fr.data.alerts).toEqual([
      expect.objectContaining({ alert_indicator: "Arrivals", alert_target: "Analamanga", alert_severity: "Critique", alert_status: "Ouverte", alert_change: "+50 %", alert_window: "2026-01-05 - 2026-01-11" }),
    ]);
    const en = await modelWith({ alerts }, "en");
    expect(en.data.alerts).toEqual([expect.objectContaining({ alert_severity: "Critical", alert_status: "Open", alert_change: "+50%" })]);
    const docx = renderDocx(makeDocx(["{#alerts}{alert_indicator} / {alert_target} / {alert_severity}{/alerts}"]), fr);
    expect(docxText(docx.file)).toContain("Arrivals / Analamanga / Critique");
  });
});

describe("narrative sections in the report language", () => {
  const preview = (): SectionPreview => ({
    key: "overview",
    title: "Overview",
    kind: "generated",
    index: 1,
    total: 2,
    footer: "1 / 2",
    runningTitle: "x",
    provisional: false,
    dataState: { states: ["published", "validated"], provisional: false, dataAsOf: null, submissions: 10 },
    blocks: [
      { type: "text", parts: [{ text: "Flows were observed." }] },
      { type: "figure", kind: "line", caption: "Figure 1", alt: "Figure 1", summary: "Entries: 1,234", series: [{ key: "entries", label: "Entries", points: [{ x: "2026-01-05", y: 1000 }, { x: "2026-01-06", y: 234 }] }] },
      { type: "figure", kind: "bars", caption: "Figure 2", alt: "Figure 2", summary: "Radio: 38%", bars: [{ key: "radio", label: "Radio", value: 38, display: "38%" }] },
      { type: "manual", body: "", savedAt: null },
    ],
    aiDraft: { text: "Reviewed text.", model: "m", generatedAt: "2026-01-12T00:00:00Z", status: "accepted", checks: { unverifiedNumbers: [] } },
  });

  it("writes English texts and number formats, and a native chart per figure", () => {
    const registry = new ChartRegistry();
    const [s] = docSections([preview()], "en", { registry, style: DEFAULT_CHART_STYLE });
    expect(s!.paragraphs.map((p) => p.para)).toEqual(["Flows were observed.", "(Section to be written by the mission.)", "[AI draft - reviewed] Reviewed text."]);
    expect(s!.figures[0]!.figure_lines).toEqual([{ line_label: "Entries", line_value: "1,234" }]);
    expect(s!.figures.map((f) => f.figure_chart)).toEqual(["__MDP_CHART_0__", "__MDP_CHART_1__"]);
    expect(registry.specs.map((c) => [c.kind, c.locale])).toEqual([
      ["line", "en"],
      ["bar", "en"],
    ]);
    // Bars of the layout are already percentages: the sign is literal, nothing is multiplied.
    expect(registry.specs[1]!.numberFormat).toBe('[$-809]0"%"');
    const fr = docSections([preview()], "fr");
    expect(fr[0]!.paragraphs[1]!.para).toBe("(Section à rédiger par la mission.)");
    expect(fr[0]!.figures[0]!.figure_chart).toBe("");
  });
});

describe("template authoring without a developer", () => {
  const catalog: Catalog = {
    locale: "fr",
    indicatorsKnown: true,
    indicators: [
      { code: "arrivals", label: "Arrivées", unit: "personnes", kind: "count" },
      { code: "origin", label: "Origine", unit: null, kind: "breakdown" },
    ],
    groups: [
      { key: "meta", items: [{ tag: "project.name", snippet: "{project.name}", label: "Nom du projet" }] },
      {
        key: "loops",
        items: [
          { tag: "by_geo.arrivals", snippet: "{#by_geo.arrivals}{geo_name} : {value}; {/by_geo.arrivals}", label: "Arrivées : une ligne par zone" },
          { tag: "by_cat.origin", snippet: "{#by_cat.origin}{geo_name} : {value} ({share}); {/by_cat.origin}", label: "Origine" },
        ],
      },
      {
        key: "charts",
        items: [
          { tag: "chart.line.arrivals", snippet: "{chart.line.arrivals}", label: "Arrivées : courbe" },
          { tag: "chart.line.arrivals@SITE", snippet: "{chart.line.arrivals@SITE}", label: "Arrivées : courbe d'un point" },
          { tag: "chart.pie.origin", snippet: "{chart.pie.origin}", label: "Origine : secteurs" },
        ],
      },
      { key: "alerts", items: [{ tag: "alerts", snippet: "{#alerts}{alert_indicator} - {alert_target}; {/alerts}", label: "Alertes" }] },
      {
        key: "sections",
        items: [{ tag: "report_sections", snippet: "{#report_sections}{section_no}. {section_title}{/report_sections}", label: "Sections" }],
      },
    ],
  };

  it("reports unknown fields, malformed charts, unknown indicators and loops over categories of a plain indicator", () => {
    const issues = checkPlaceholders(
      [
        { name: "ind.arrivals", kind: "value" },
        { name: "geo_name", kind: "other" },
        { name: "ind.nope", kind: "value" },
        { name: "by_cat.arrivals", kind: "loop" },
        { name: "chart.pie.a+b", kind: "chart" },
        { name: "chart.bar.by_cat.arrivals", kind: "chart" },
        { name: "chart.line.ghost", kind: "chart" },
        { name: "titre_libre", kind: "other" },
        { name: "alerts", kind: "loop" },
        { name: "period.prev.label", kind: "meta" },
      ],
      catalog,
    );
    expect(issues).toEqual([
      { name: "ind.nope", reason: "unknown_indicator", detail: "nope" },
      { name: "by_cat.arrivals", reason: "not_breakdown", detail: "arrivals" },
      { name: "chart.pie.a+b", reason: "unknown_indicator", detail: "a" },
      { name: "chart.bar.by_cat.arrivals", reason: "not_breakdown", detail: "arrivals" },
      { name: "chart.line.ghost", reason: "unknown_indicator", detail: "ghost" },
      { name: "titre_libre", reason: "unknown_syntax" },
    ]);
    // Without a catalogue only the grammar is checked (template upload).
    expect(checkPlaceholders([{ name: "ind.nope", kind: "value" }, { name: "chart.x", kind: "chart" }], null)).toEqual([{ name: "chart.x", reason: "invalid_chart", detail: "syntax" }]);
  });

  it("produces a sample template that is itself a valid template listing every field", async () => {
    const sample = sampleTemplateDocx(catalog);
    const names = (await inspectTemplate("docx", sample)).map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(["project.name", "by_geo.arrivals", "by_cat.origin", "chart.line.arrivals", "chart.pie.origin", "alerts", "report_sections", "figure_chart", "data.notice"]));
    // The per-site line needs a real site code: it is shown as an instruction, not as a field.
    expect(names).not.toContain("chart.line.arrivals@SITE");
    expect(checkPlaceholders(await inspectTemplate("docx", sample), catalog)).toEqual([]);
    expect(sampleTemplateDocx(catalog).equals(sample)).toBe(true);
  });
});
