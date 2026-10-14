import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { reportParametersSchema } from "@mdp/shared";
import { buildRenderModel } from "../src/reports/data";
import { renderDocx, renderXlsx } from "../src/reports/render";
import { inspectTemplate } from "../src/reports/template";
import { docxText, FakeIndicatorProvider, makeDocx, makeXlsx, PERIOD, sampleValues } from "./fixtures";

const params = reportParametersSchema.parse({ period: PERIOD });

async function model(over: Partial<Parameters<typeof buildRenderModel>[0]> = {}, states = params.states) {
  const provider = new FakeIndicatorProvider(sampleValues("validated"));
  const result = await provider.getValues({ states });
  return buildRenderModel({
    title: "Weekly report",
    versionNo: 1,
    project: { name: "Flow monitoring", code: "FMP" },
    parameters: { ...params, states },
    result,
    drafts: [],
    includePendingDrafts: false,
    ...over,
  });
}

const DOCX = () =>
  makeDocx([
    "{report.title} - {period.label} - {project.name}",
    "Arrivals: {ind.arrivals} {ind.arrivals.unit}; Analamanga: {ind.arrivals@MG-ANA}",
    "{#by_geo.arrivals}{geo_name}={value};{/by_geo.arrivals}",
    "{data.notice}",
    "{ai.summary}",
    "{ind.unknown}",
  ]);

describe("template inspection (R-RP-1)", () => {
  it("lists named fields of a DOCX with their kind", async () => {
    const list = await inspectTemplate("docx", DOCX());
    const byName = Object.fromEntries(list.map((p) => [p.name, p.kind]));
    expect(byName["ind.arrivals"]).toBe("value");
    expect(byName["ai.summary"]).toBe("narrative");
    expect(byName["by_geo.arrivals"]).toBe("loop");
    expect(byName["period.label"]).toBe("meta");
  });

  it("rejects non Office files and malformed placeholders", async () => {
    await expect(inspectTemplate("docx", Buffer.from("not a zip"))).rejects.toMatchObject({ code: "invalid_template" });
    await expect(inspectTemplate("docx", makeDocx(["{#open} never closed"]))).rejects.toMatchObject({ code: "invalid_template" });
  });

  it("lists named fields of an XLSX", async () => {
    const xlsx = await makeXlsx([["{project.name}", "{ind.arrivals}"], ["{by_geo.arrivals[].geo_name}", "{by_geo.arrivals[].value_raw}"]]);
    const names = (await inspectTemplate("xlsx", xlsx)).map((p) => p.name);
    expect(names).toEqual(["by_geo.arrivals", "ind.arrivals", "project.name"]);
  });
});

describe("deterministic generation (R-RP-3)", () => {
  it("fills a DOCX and two runs are byte identical", async () => {
    const m = await model();
    const a = renderDocx(DOCX(), m);
    await new Promise((r) => setTimeout(r, 1100));
    const b = renderDocx(DOCX(), m);
    expect(a.file.equals(b.file)).toBe(true);
    const text = docxText(a.file);
    expect(text).toContain("Weekly report - 2026-W02 - Flow monitoring");
    expect(text).toContain("Arrivals: 1 234,5 persons");
    expect(text).toContain("Analamanga=600;");
    expect(text).toContain("Atsimo-Andrefana=634,5;");
    expect(a.missing).toEqual(["ai.summary", "ind.unknown"]);
  });

  it("fills an XLSX with typed numbers and repeated rows, byte identical across runs", async () => {
    const tpl = await makeXlsx([
      ["{project.name}", "{ind.arrivals.raw}"],
      ["{by_geo.arrivals[].geo_name}", "{by_geo.arrivals[].value_raw}"],
      ["end", "{period.label}"],
    ]);
    const m = await model();
    const a = await renderXlsx(tpl, m);
    await new Promise((r) => setTimeout(r, 1100));
    const b = await renderXlsx(tpl, m);
    expect(a.file.equals(b.file)).toBe(true);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(a.file as unknown as ArrayBuffer);
    const ws = wb.worksheets[0]!;
    expect(ws.getCell("A1").value).toBe("Flow monitoring");
    expect(ws.getCell("B1").value).toBe(1234.5);
    expect(ws.getCell("A2").value).toBe("Analamanga");
    expect(ws.getCell("B2").value).toBe(600);
    expect(ws.getCell("A3").value).toBe("Atsimo-Andrefana");
    expect(ws.getCell("B3").value).toBe(634.5);
    expect(ws.getCell("A4").value).toBe("end");
    expect(ws.getCell("B4").value).toBe("2026-W02");
  });
});

describe("data state and AI drafts in the render model", () => {
  it("never renders values whose state is not selected", async () => {
    const provider = new FakeIndicatorProvider(sampleValues("provisional"));
    const result = await provider.getValues({ states: ["provisional"] });
    const m = buildRenderModel({
      title: "t",
      versionNo: 1,
      project: { name: "p", code: "c" },
      parameters: params, // validated + published only
      result,
      drafts: [],
      includePendingDrafts: false,
    });
    expect(m.data["ind.arrivals"]).toBeUndefined();
    expect(m.dataState.valueCount).toBe(0);
  });

  it("flags provisional data and records the data state", async () => {
    const m = await model({}, ["validated", "provisional"]);
    expect(m.dataState.provisional).toBe(true);
    expect(String(m.data["data.notice"])).toContain("provisoires");
    expect(m.dataState.dataAsOf).toBe("2026-01-12T08:00:00.000Z");
    expect(m.dataState.valuesSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(m.dataState.datasets).toEqual([]);
  });

  it("records the batches behind the figures with the fingerprint of their composition, ordered by code (ADR-0019)", async () => {
    const ref = (code: string, datasetId: string) => ({ datasetId, code, state: "validated", count: 3, sha256: "a".repeat(64), snapshotSha256: "a".repeat(64), frozenAt: "2026-03-10T00:00:00.000Z" });
    const m = await model({ datasets: [ref("S12", "d2"), ref("S11", "d1")] });
    expect(m.dataState.datasets.map((d) => d.code)).toEqual(["S11", "S12"]);
    expect(m.dataState.datasets[0]).toMatchObject({ datasetId: "d1", sha256: "a".repeat(64), snapshotSha256: "a".repeat(64) });
  });

  it("inserts only reviewed drafts, always marked, never rejected ones", async () => {
    const drafts = [
      { id: "1", sectionKey: "summary", text: "Arrivals rose.", status: "accepted" as const },
      { id: "2", sectionKey: "trends", text: "Pending text", status: "pending" as const },
      { id: "3", sectionKey: "geo", text: "Rejected text", status: "rejected" as const },
    ];
    const m = await model({ drafts });
    expect(m.data["ai.summary"]).toBe("[Brouillon IA - relu] Arrivals rose.");
    expect(m.data["ai.trends"]).toBeUndefined();
    expect(m.data["ai.geo"]).toBeUndefined();
    const m2 = await model({ drafts, includePendingDrafts: true });
    expect(m2.data["ai.trends"]).toBe("[Brouillon IA - à relire] Pending text");
    expect(m2.usedDraftIds).toEqual(["1", "2"].sort());
  });
});
