import PizZip from "pizzip";
import { describe, expect, it } from "vitest";
import { reportParametersSchema } from "@mdp/shared";
import {
  buildRenderModel,
  ChartRegistry,
  chartSpaceXml,
  DEFAULT_CHART_STYLE,
  formatOfFileName,
  inspectTemplate,
  multiIndicatorSpec,
  parseChartTag,
  pptxTable,
  pptxTextBox,
  renderDocx,
  renderPptx,
  resolveTemplateCharts,
  sampleTemplatePptx,
  slideOrder,
  type Catalog,
  type RenderModel,
} from "../src";
import { dashboardValues, docxText, FakeIndicatorProvider, FakeReportProvider, makeDocx, makePptx, PERIOD, pptxText } from "./fixtures";

/**
 * PowerPoint reports (ADR-0024): same grammar as Word in the text boxes and tables of the slides, native chart
 * frames in place of the shapes carrying a chart tag, automatic numbering, draft stamp, deterministic bytes.
 */

const params = reportParametersSchema.parse({ period: PERIOD });
const spaces = (s: unknown) => String(s).replace(/[\u202f\u00a0]/g, " ");

async function deckModel(opts: { states?: ("validated" | "published" | "provisional")[]; locale?: "fr" | "en" } = {}): Promise<RenderModel> {
  const states = opts.states ?? params.states;
  const provisional = states.includes("provisional");
  const result = await new FakeIndicatorProvider(dashboardValues(provisional ? "provisional" : "validated")).getValues({ states });
  const fake = new FakeReportProvider();
  const series = await fake.getSeries({ indicatorCodes: ["arrivals"] });
  return buildRenderModel({
    title: "Flow Monitoring Dashboard",
    versionNo: 2,
    project: { name: "Flow monitoring", code: "FMP" },
    parameters: { ...params, states, locale: opts.locale ?? "fr" },
    result,
    drafts: [{ id: "1", sectionKey: "summary", text: "Flows rose.", status: "accepted" }],
    includePendingDrafts: false,
    alerts: fake.alerts,
    indicatorKinds: { arrivals: "count", departures: "count", share_women: "ratio" },
    dailySeries: { arrivals: series.series[0]!.points },
  });
}

/** Resolves the chart tags of a deck the way the generation does. */
async function withCharts(model: RenderModel, template: Buffer): Promise<RenderModel> {
  const tags = (await inspectTemplate("pptx", template)).filter((p) => p.kind === "chart").map((p) => p.name);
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

describe("pptx templates: inspection", () => {
  it("lists the fields of the slides, including tags split over several runs and loops in table rows", async () => {
    const list = await inspectTemplate("pptx", makePptx());
    const byName = Object.fromEntries(list.map((p) => [p.name, p.kind]));
    expect(byName["ind.arrivals"]).toBe("value");
    expect(byName["ind.arrivals.n"]).toBe("value");
    expect(byName["ind.arrivals.perObservedDay"]).toBe("value");
    expect(byName["period.label"]).toBe("meta");
    expect(byName["fig"]).toBe("meta");
    expect(byName["tab"]).toBe("meta");
    expect(byName["site_table"]).toBe("loop");
    expect(byName["alerts"]).toBe("loop");
    expect(byName["chart.pie.arrivals+departures"]).toBe("chart");
    expect(byName["chart.bar.arrivals"]).toBe("chart");
    expect(byName["chart.line.arrivals+departures"]).toBe("chart");
    expect(byName["ai.summary"]).toBe("narrative");
  });

  it("refuses a Word file uploaded as .pptx, malformed placeholders and archive bombs", async () => {
    await expect(inspectTemplate("pptx", makeDocx(["{ind.arrivals}"]))).rejects.toMatchObject({ code: "invalid_template" });
    await expect(inspectTemplate("pptx", Buffer.from("not a zip"))).rejects.toMatchObject({ code: "invalid_template" });
    const broken = makePptx({ cover: ["{#open} never closed"] });
    await expect(inspectTemplate("pptx", broken)).rejects.toMatchObject({ code: "invalid_template" });
    // A deck whose single slide inflates far beyond the cap: refused before any parser decompresses it.
    const bomb = new PizZip(makePptx());
    bomb.file("ppt/slides/slide9.xml", "0".repeat(60 * 1024 * 1024));
    await expect(inspectTemplate("pptx", bomb.generate({ type: "nodebuffer", compression: "DEFLATE" }))).rejects.toMatchObject({ code: "archive_too_large" });
  });

  it("knows the office format of a generated file from its name", () => {
    expect(formatOfFileName("flows-v3.pptx")).toBe("pptx");
    expect(formatOfFileName("flows-v3.XLSX")).toBe("xlsx");
    expect(formatOfFileName("flows-v3.docx")).toBe("docx");
    expect(formatOfFileName(null)).toBe("docx");
  });
});

describe("pptx rendering (R-RP-3, ADR-0024)", () => {
  it("fills text boxes and tables, repeats table rows, numbers figures and tables, and two renders are byte identical", async () => {
    const template = makePptx();
    const model = await withCharts(await deckModel(), template);
    const a = renderPptx(template, model);
    await new Promise((r) => setTimeout(r, 1100));
    const b = renderPptx(template, model);
    expect(a.file.equals(b.file)).toBe(true);
    expect(a.missing).toEqual(["ind.unknown"]);
    const text = spaces(pptxText(a.file));
    expect(text).toContain("Flow Monitoring Dashboard");
    expect(text).toContain("2026-W02 (2026-01-05 - 2026-01-11)");
    // The tag split over three runs was put back together.
    expect(text).toContain("1 200");
    expect(text).toContain("Arrivals (n = 1 200)");
    expect(text).toContain("Figure 1 - Arrivals");
    expect(text).toContain("Figure 2 - origin");
    expect(text).toContain("Figure 3 - daily flows");
    expect(text).toContain("Table 1 - sites");
    expect(text).toContain("Table 2 - alerts (1)");
    // One row per monitoring site, with its reference population.
    expect(text).toContain("Port A\n700\n700");
    expect(text).toContain("Port B\n500\n500");
    expect(text).toContain("Arrivals\nAnalamanga\nCritique");
    expect(text).toContain("171,4 per observed day (7 days)");
    expect(text).toContain("[Brouillon IA - relu] Flows rose.");
    // Validated data only: no draft stamp, empty notice.
    expect(text).not.toContain("BROUILLON");
    expect(text).not.toContain("__MDP_");
  });

  it("replaces the shapes carrying a chart tag by native chart frames of the same geometry, with valid parts", async () => {
    const template = makePptx();
    const model = await withCharts(await deckModel(), template);
    expect(model.charts.map((c) => c.kind)).toEqual(["bar", "line", "pie"]);
    const out = renderPptx(template, model);
    const zip = new PizZip(out.file);
    const names = Object.keys(zip.files).filter((n) => !zip.files[n]!.dir);
    expect(names).toEqual(
      expect.arrayContaining(["ppt/charts/chart1.xml", "ppt/charts/chart2.xml", "ppt/charts/chart3.xml", "ppt/charts/_rels/chart1.xml.rels", "ppt/embeddings/mdp-chart-1.xlsx"]),
    );
    const slide = zip.file("ppt/slides/slide2.xml")!.asText();
    expect(slide.match(/<p:graphicFrame>/g)).toHaveLength(3);
    expect(slide).not.toContain("__MDP_CHART");
    // Same position and size as the shape that held the tag (the pie box of the fixture).
    expect(slide).toContain('<p:xfrm><a:off x="400000" y="2300000"/><a:ext cx="3000000" cy="2000000"/></p:xfrm>');
    // Unique shape ids, chart relationships, content types, workbook default.
    const ids = [...slide.matchAll(/<p:cNvPr\b[^>]*\sid="(\d+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    const rels = zip.file("ppt/slides/_rels/slide2.xml.rels")!.asText();
    expect(rels).toContain('Id="rIdMdpChart1"');
    expect(rels).toContain('Target="../charts/chart1.xml"');
    expect(slide).toContain('r:id="rIdMdpChart1"');
    const types = zip.file("[Content_Types].xml")!.asText();
    expect(types).toContain('PartName="/ppt/charts/chart3.xml"');
    expect(types).toContain('Extension="xlsx"');
    // Chart parts: a pie of the totals of the two indicators, horizontal bars per site, two daily lines.
    const charts = [1, 2, 3].map((n) => zip.file(`ppt/charts/chart${n}.xml`)!.asText());
    expect(charts.some((c) => c.includes("<c:pieChart>") && c.includes("<c:v>Arrivals</c:v>") && c.includes("<c:v>Departures</c:v>"))).toBe(true);
    expect(charts.some((c) => c.includes('<c:barDir val="bar"/>') && c.includes("<c:v>Port A</c:v>"))).toBe(true);
    expect(charts.some((c) => c.includes("<c:lineChart>") && c.includes("[$-40C]#,##0"))).toBe(true);
    // Slides keep their own background: the chart space has no fill.
    for (const c of charts) expect(/<\/c:chart><c:spPr><a:noFill\/>/.test(c)).toBe(true);
    expect(zip.file("ppt/charts/_rels/chart1.xml.rels")!.asText()).toContain('Target="../embeddings/mdp-chart-1.xlsx"');
    // Fixed dates: no generation time in the package.
    expect(zip.file("docProps/core.xml")!.asText()).toContain("2000-01-01T00:00:00Z");
  });

  it("stamps every slide as a draft when the figures include provisional data, in the language of the report", async () => {
    const template = makePptx();
    const fr = renderPptx(template, await withCharts(await deckModel({ states: ["validated", "provisional"] }), template));
    expect(fr.file.length).toBeGreaterThan(0);
    const frText = pptxText(fr.file);
    expect(frText.match(/BROUILLON - données provisoires, non validées/g)).toHaveLength(3);
    expect(frText).toContain("Données provisoires");
    const en = renderPptx(template, await withCharts(await deckModel({ states: ["validated", "provisional"], locale: "en" }), template));
    expect(pptxText(en.file).match(/DRAFT - provisional data, not validated/g)).toHaveLength(3);
  });

  it("writes a dash for a small cell hidden by the provider and never its value", async () => {
    const template = makePptx({ extraSlides: [[pptxTextBox({ id: 2, name: "Ratio", x: 0, y: 0, cx: 1000, cy: 1000, paragraphs: ["{ind.share_women@SITE-B} / {ind.share_women} (n = {ind.share_women.n})"] })]] });
    const out = renderPptx(template, await withCharts(await deckModel(), template));
    expect(spaces(pptxText(out.file))).toContain("- / 51,25 (n = 2 000)");
  });

  it("removes a chart marker that is not in a shape (table cell) and numbers across slides in presentation order", async () => {
    const extra = [
      pptxTextBox({ id: 2, name: "Caption", x: 0, y: 0, cx: 10, cy: 10, paragraphs: ["Figure {fig}"] }),
      pptxTable({ id: 3, name: "Cell chart", x: 0, y: 100, cx: 1000, cy: 100, rows: [["Chart in a cell"], ["{chart.bar.arrivals}"]] }),
    ];
    const template = makePptx({ extraSlides: [extra] });
    expect(slideOrder(new PizZip(template))).toEqual(["ppt/slides/slide1.xml", "ppt/slides/slide2.xml", "ppt/slides/slide3.xml", "ppt/slides/slide4.xml"]);
    const out = renderPptx(template, await withCharts(await deckModel(), template));
    const slide4 = new PizZip(out.file).file("ppt/slides/slide4.xml")!.asText();
    expect(slide4).not.toContain("__MDP_CHART");
    expect(slide4).not.toContain("<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id=\"4\"");
    expect(pptxText(out.file)).toContain("Figure 4");
  });
});

describe("figures, tables and multi-indicator charts", () => {
  it("numbers {fig} and {tab} in a Word document too", async () => {
    const template = makeDocx(["Figure {fig} and table {tab}", "Figure {fig}", "{#by_geo.arrivals}Figure {fig} {geo_name}; {/by_geo.arrivals}"]);
    const model = await deckModel();
    const out = renderDocx(template, model);
    expect(docxText(out.file)).toContain("Figure 1 and table 1");
    expect(docxText(out.file)).toContain("Figure 2");
    expect(out.missing).toEqual([]);
  });

  it("builds stacked bars from several indicators with categories, and bars or slices of totals otherwise", () => {
    const data: Record<string, unknown> = {
      "by_cat.women": [
        { geo_code: "c1", geo_name: "Children", value_raw: 10 },
        { geo_code: "c2", geo_name: "15-30", value_raw: 30 },
        { geo_code: "c3", geo_name: "30+", value_raw: 20 },
      ],
      "by_cat.men": [
        { geo_code: "c2", geo_name: "15-30", value_raw: 40 },
        { geo_code: "c3", geo_name: "30+", value_raw: 25 },
      ],
      "ind.women.label": "Women",
      "ind.men.label": "Men",
      "ind.entries.raw": 1200,
      "ind.exits.raw": 800,
      "ind.transit.raw": 50,
    };
    const titleOf = (c: string) => (data[`ind.${c}.label`] as string | undefined) ?? c;
    const stacked = multiIndicatorSpec("bar", ["women", "men"], "auto", data, titleOf, { locale: "en", style: DEFAULT_CHART_STYLE })!;
    expect(stacked.categories).toEqual(["Children", "15-30", "30+"]);
    expect(stacked.series).toEqual([
      { name: "Women", values: [10, 30, 20] },
      { name: "Men", values: [null, 40, 25] },
    ]);
    const xml = chartSpaceXml(stacked);
    expect(xml).toContain('<c:grouping val="stacked"/>');
    expect(xml).toContain('<c:overlap val="100"/>');
    expect(xml).toContain('<c:legendPos val="b"/>');
    const pie = multiIndicatorSpec("pie", ["entries", "exits", "transit"], "auto", data, titleOf, { locale: "en", style: DEFAULT_CHART_STYLE })!;
    expect(pie.categories).toEqual(["entries", "exits", "transit"]);
    expect(pie.series[0]!.values).toEqual([1200, 800, 50]);
    expect(parseChartTag("chart.pie.entries+exits+transit")).toMatchObject({ ok: true, ref: { kind: "pie", codes: ["entries", "exits", "transit"] } });
    expect(multiIndicatorSpec("donut", ["ghost"], "auto", data, titleOf, { locale: "fr", style: DEFAULT_CHART_STYLE })).toBeNull();
  });

  it("gives every figure its reference population and daily averages, and shares with their denominator", async () => {
    const m = await deckModel();
    expect(spaces(m.data["ind.arrivals.n"])).toBe("1 200");
    expect(m.data["ind.arrivals.n.raw"]).toBe(1200);
    expect(spaces(m.data["ind.share_women.n"])).toBe("2 000");
    expect(m.data["period.days"]).toBe("7");
    expect(m.data["ind.arrivals.observedDays"]).toBe("7");
    expect(spaces(m.data["ind.arrivals.perObservedDay"])).toBe("171,4");
    expect(spaces(m.data["ind.arrivals.perDay"])).toBe("171,4");
    const rows = m.data["by_site.arrivals"] as { geo_name: string; share: string; share_n: string; n: string }[];
    expect(rows.map((r) => [r.geo_name, spaces(r.share), spaces(r.share_n), spaces(r.n)])).toEqual([
      ["Port A", "58,3 %", "58,3 % (sur 1 200)", "700"],
      ["Port B", "41,7 %", "41,7 % (sur 1 200)", "500"],
    ]);
    const en = await deckModel({ locale: "en" });
    expect(spaces((en.data["by_site.arrivals"] as { share_n: string }[])[0]!.share_n)).toBe("58.3 % (of 1,200)");
  });
});

describe("sample PowerPoint template", () => {
  const catalog: Catalog = {
    locale: "fr",
    indicatorsKnown: true,
    indicators: [
      { code: "arrivals", label: "Arrivées", unit: "personnes", kind: "count" },
      { code: "departures", label: "Départs", unit: "personnes", kind: "count" },
      { code: "share_women", label: "Part des femmes", unit: "%", kind: "ratio" },
    ],
    groups: [
      { key: "meta", items: [{ tag: "project.name", snippet: "{project.name}", label: "Nom du projet" }, { tag: "fig", snippet: "{fig}", label: "Numéro de figure" }] },
      { key: "indicators", items: [{ tag: "ind.arrivals", snippet: "{ind.arrivals}", label: "Arrivées : valeur" }, { tag: "ind.arrivals.n", snippet: "{ind.arrivals.n}", label: "Arrivées : effectif" }] },
      { key: "loops", items: [{ tag: "site_table", snippet: "{#site_table}{geo_name} | {ind.arrivals}; {/site_table}", label: "Tableau des points" }] },
      {
        key: "charts",
        items: [
          { tag: "chart.line.arrivals+departures", snippet: "{chart.line.arrivals+departures}", label: "Courbes" },
          { tag: "chart.pie.arrivals+departures", snippet: "{chart.pie.arrivals+departures}", label: "Secteurs" },
          { tag: "chart.line.arrivals@SITE", snippet: "{chart.line.arrivals@SITE}", label: "Courbe d'un point" },
        ],
      },
      { key: "alerts", items: [{ tag: "alerts", snippet: "{#alerts}{alert_indicator}{/alerts}", label: "Alertes" }, { tag: "alerts.count", snippet: "{alerts.count}", label: "Nombre d'alertes" }] },
    ],
  };

  it("is a valid deck listing every field, deterministic, without any image, and renders with data", async () => {
    const sample = sampleTemplatePptx(catalog);
    expect(sample.equals(sampleTemplatePptx(catalog))).toBe(true);
    expect(sample.length).toBeLessThan(200 * 1024);
    const zip = new PizZip(sample);
    expect(Object.keys(zip.files).some((n) => /^ppt\/media\//.test(n))).toBe(false);
    expect(zip.file("ppt/presentation.xml")!.asText()).toContain('<p:sldSz cx="7556500" cy="10699750"/>');
    const names = (await inspectTemplate("pptx", sample)).map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(["project.name", "ind.arrivals", "ind.arrivals.n", "site_table", "alerts", "chart.line.arrivals+departures", "chart.pie.arrivals+departures", "fig", "tab", "data.notice"]));
    expect(names).not.toContain("chart.line.arrivals@SITE");
    // Colours come from the style: an accent other than the default appears in the deck, the default does not.
    const styled = sampleTemplatePptx(catalog, { accent: "116633", text: "222222" });
    expect(new PizZip(styled).file("ppt/slides/slide1.xml")!.asText()).toContain('val="116633"');
    expect(new PizZip(styled).file("ppt/slides/slide1.xml")!.asText()).not.toContain('val="0033A0"');
    const out = renderPptx(sample, await withCharts(await deckModel(), sample));
    const text = spaces(pptxText(out.file));
    expect(text).toContain("Flow Monitoring Dashboard");
    expect(text).toContain("Figure 1 - Courbes");
    expect(text).toContain("Tableau 1 -");
    expect(new PizZip(out.file).file("ppt/charts/chart1.xml")).not.toBeNull();
  });
});
