import PizZip from "pizzip";
import { describe, expect, it } from "vitest";
import { assertZipWithinLimits, buildPoints, inspectTemplate, suppressSmallCells, ZIP_MAX_ENTRIES, type ExportableRow } from "../src";
import { makeDocx, PERIOD } from "./fixtures";

/** Pure tests: archive-bomb guard of template uploads and small-cell suppression of exports. No database. */

function zip(entries: Record<string, string | Uint8Array>): Buffer {
  const z = new PizZip();
  for (const [name, data] of Object.entries(entries)) z.file(name, data);
  return z.generate({ type: "nodebuffer", compression: "DEFLATE" });
}

describe("template archives (zip bomb)", () => {
  it("accepts an ordinary Office document", async () => {
    const docx = makeDocx(["{project.name}"]);
    expect(assertZipWithinLimits(docx).entries).toBeGreaterThan(0);
    await expect(inspectTemplate("docx", docx)).resolves.toEqual(expect.arrayContaining([{ name: "project.name", kind: "meta" }]));
  });

  it("refuses an archive that expands beyond 50 MB, before any parser opens it", async () => {
    const bomb = zip({ "[Content_Types].xml": "<Types/>", "word/document.xml": new Uint8Array(60 * 1024 * 1024) });
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(() => assertZipWithinLimits(bomb)).toThrow(/50 MB/);
    await expect(inspectTemplate("docx", bomb)).rejects.toMatchObject({ code: "archive_too_large", status: 422 });
  });

  it("does not trust the sizes declared in the central directory", () => {
    const bomb = zip({ "a.xml": new Uint8Array(60 * 1024 * 1024) });
    const lying = Buffer.from(bomb);
    const cd = lying.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    lying.writeUInt32LE(10, cd + 24); // declared uncompressed size: 10 bytes
    expect(() => assertZipWithinLimits(lying)).toThrow(/50 MB/);
  });

  it("refuses more than 1000 entries and anything that is not a ZIP", async () => {
    const many: Record<string, string> = {};
    for (let i = 0; i <= ZIP_MAX_ENTRIES; i++) many[`f${i}.xml`] = "x";
    await expect(inspectTemplate("xlsx", zip(many))).rejects.toMatchObject({ code: "archive_too_large" });
    await expect(inspectTemplate("docx", Buffer.from("definitely not an archive, just text"))).rejects.toMatchObject({ code: "invalid_template" });
    expect(assertZipWithinLimits(zip({ a: "x" }), { maxEntries: 1 }).entries).toBe(1);
  });
});

describe("small-cell suppression (R-NF-15)", () => {
  const cell = (key: string, value: number | null, base?: number): { key: string; value: number | null; base?: number; suppressed?: boolean } => ({ key, value, ...(base === undefined ? {} : { base }) });

  it("suppresses cells below the threshold and one more when a single cell of a group is hidden", () => {
    const out = suppressSmallCells([cell("*", 100, 100), cell("a", 3, 3), cell("b", 50, 50), cell("c", 40, 40)], 5, (c) => (c.key === "*" ? null : "g"));
    expect(out.map((c) => [c.key, c.value, Boolean(c.suppressed)])).toEqual([
      ["*", 100, false],
      ["a", null, true],
      ["b", 50, false],
      ["c", null, true],
    ]);
  });

  it("adds no secondary cell when two are already hidden, and does nothing at threshold 0", () => {
    const two = suppressSmallCells([cell("a", 2, 2), cell("b", 4, 4), cell("c", 40, 40)], 5, () => "g");
    expect(two.map((c) => c.value)).toEqual([null, null, 40]);
    expect(suppressSmallCells([cell("a", 2, 2)], 0, () => "g")[0]).toMatchObject({ value: 2 });
    // Groups are independent; an unknown base is never suppressed by the primary rule.
    const groups = suppressSmallCells([cell("a", 1, 1), cell("b", 9, 9), cell("x", 1), cell("y", 9)], 5, (c) => (["a", "b"].includes(c.key) ? "g1" : "g2"));
    expect(groups.map((c) => c.value)).toEqual([null, null, 1, 9]);
  });

  it("keeps suppressed rows out of the export points with the reason 'suppressed'", () => {
    const row = (unitCode: string, value: number, base: number): ExportableRow => ({ indicatorCode: "arrivals", unitCode, unitName: unitCode, periodStart: PERIOD.start, periodEnd: PERIOD.end, value, base, dataState: "validated" });
    const { points, excluded } = buildPoints({
      rows: [row("MG-A", 3, 3), row("MG-B", 70, 70), row("MG-C", 80, 80)],
      mappings: [{ indicatorCode: "arrivals", targetElement: "DE1", targetOptions: {}, transform: { scale: 1, integer: false }, enabled: true }],
      unitMap: new Map([["MG-A", "OU1"], ["MG-B", "OU2"], ["MG-C", "OU3"]]),
      period: PERIOD,
      exportableStates: ["validated"],
      minCellSize: 5,
    });
    expect(points.map((p) => p.unitCode)).toEqual(["MG-C"]);
    expect(excluded.filter((e) => e.reason === "suppressed").map((e) => e.unitCode).sort()).toEqual(["MG-A", "MG-B"]);
  });
});
