import { describe, expect, it } from "vitest";
import { allocate, buildDemoData, dayIso, demoAlerts, expectedFigures, largestRemainder, mockSeries, SITE_SPECS, unitCode, UNASSIGNED } from "../scripts/demo/dataset";
import { demoDashboard, indicatorSpecs } from "../scripts/demo/config";
import { feWidgetSchema, indicatorDefinitionSchema } from "@mdp/shared";

describe("demonstration data set (pure, no database)", () => {
  const data = buildDemoData();

  it("reproduces the totals of the capture", () => {
    expect(expectedFigures(data)).toEqual({ observed: 34546, entries: 24006, exits: 10540, interviews: 2709, women: 1157, records: 37261 });
    expect(data.counts).toEqual({ fmr: 34546, fms: 2709, sup: 6 });
  });

  it("gives every point the interviews, answers and unresolved labels of the monitoring point pages", () => {
    const fms = data.records.filter((r) => r.form === "fms");
    for (const s of SITE_SPECS) {
      const mine = fms.filter((r) => r.siteCode === s.code);
      expect(mine, s.code).toHaveLength(s.interviews);
      expect(mine.filter((r) => r.payload.origin_region).length, s.code).toBe(Object.values(s.originAnswers).reduce((a, b) => a + b, 0));
      expect(mine.filter((r) => r.payload.destination_region).length, s.code).toBe(Object.values(s.destAnswers).reduce((a, b) => a + b, 0));
      expect(mine.filter((r) => r.payload.sex === "female").length, s.code).toBe(s.profile.f15 + s.profile.f30 + s.profile.fo);
    }
    expect(fms.filter((r) => r.siteCode === null)).toHaveLength(UNASSIGNED.interviews);
    const labels = (code: string | null) => new Set(fms.filter((r) => r.siteCode === code && r.locationStatus === "quarantined").map((r) => r.locationLabel));
    expect([...labels(SITE_SPECS[3]!.code)]).toEqual(["Katsepy"]);
    for (const s of SITE_SPECS.slice(0, 3)) expect(labels(s.code).size, s.code).toBe(0);
  });

  it("is deterministic", () => {
    const again = buildDemoData();
    expect(again.records[1234]).toEqual(data.records[1234]);
    expect(again.records.at(-1)).toEqual(data.records.at(-1));
  });

  it("matches the movements of 2 June 2026 (269 entries, 141 exits)", () => {
    const last = data.records.filter((r) => r.form === "fmr" && dayIso(r.day) === "2026-06-02");
    expect(last.filter((r) => r.payload.direction === "entry")).toHaveLength(269);
    expect(last.filter((r) => r.payload.direction === "exit")).toHaveLength(141);
  });

  it("codes regions as MG-<NAME IN CAPITALS WITHOUT ACCENTS>", () => {
    expect(unitCode("Boeny")).toBe("MG-BOENY");
    expect(unitCode("Amoron'i Mania")).toBe("MG-AMORON-I-MANIA");
    expect(unitCode("Alaotra-Mangoro")).toBe("MG-ALAOTRA-MANGORO");
    expect(unitCode("Atsimo-Andrefana")).toBe("MG-ATSIMO-ANDREFANA");
  });

  it("allocates integer matrices that keep both margins", () => {
    const m = allocate([10, 20, 30], [25, 35], [[1, 1], [1, 3], [0, 1]]);
    expect(m.map((r) => r[0]! + r[1]!)).toEqual([10, 20, 30]);
    expect([0, 1].map((j) => m.reduce((a, r) => a + r[j]!, 0))).toEqual([25, 35]);
    expect(largestRemainder([1, 1, 1], 10)).toEqual([4, 3, 3]);
    expect(() => allocate([1], [2], [[1]])).toThrow();
  });

  it("derives alerts consistent with their rules", () => {
    const [relative, absolute] = demoAlerts(mockSeries());
    expect(relative!.changePct).toBeGreaterThan(50);
    expect(absolute!.value).toBeGreaterThan(absolute!.limit as number);
  });

  it("only uses valid indicator definitions and dashboard widgets (contract schemas)", () => {
    const specs = indicatorSpecs();
    expect(new Set(specs.map((s) => s.code)).size).toBe(specs.length);
    for (const s of specs) expect(() => indicatorDefinitionSchema.parse(s.definition), s.code).not.toThrow();
    const codes = new Set(specs.map((s) => s.code));
    const dashboard = demoDashboard();
    for (const w of dashboard.widgets) {
      expect(() => feWidgetSchema.parse(w), w.title).not.toThrow();
      if (w.indicatorId) expect(codes.has(w.indicatorId), w.title).toBe(true);
    }
  });
});
