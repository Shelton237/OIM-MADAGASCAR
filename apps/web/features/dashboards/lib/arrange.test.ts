import { describe, expect, it } from "vitest";
import { DEMO_INDICATORS, demoWidgets } from "../mocks/demo";
import { buildSpec, specToParams } from "./filters";
import { formatIsoRange } from "./format";
import { arrange, isReferenceLayout, splitBySex } from "./arrange";
import { parseZone } from "./zone";

describe("arrange (reference layout)", () => {
  const a = arrange(demoWidgets(), DEMO_INDICATORS);

  it("puts the six unrestricted key figures on the strip and the two daily ones apart", () => {
    expect(a.strip.map((w) => w.title)).toEqual([
      "Voyageurs observés",
      "Entretiens réalisés",
      "Entrées",
      "Sorties",
      "Points de suivi actifs",
      "Alertes ouvertes",
    ]);
    // The daily figures carry no typed title: the national panel names and dates them in the interface language.
    expect(a.day?.indicatorId).toBe("ind-observed");
    expect(a.dayEntries?.indicatorId).toBe("ind-entries");
  });

  it("recognises the blocks by indicator code and leaves nothing over", () => {
    expect(a.map?.id).toBe("map");
    expect(a.origin?.id).toBe("origin");
    expect(a.quality).toHaveLength(4);
    expect(a.flows?.id).toBe("flows");
    expect([a.direction?.id, a.demographic?.id, a.transport?.id]).toEqual(["dir", "demo", "transport"]);
    expect(a.rest).toEqual([]);
    expect(isReferenceLayout(a)).toBe(true);
  });

  it("keeps unknown widgets in the ordinary grid and refuses the layout for a custom composition", () => {
    const custom = arrange([{ ...demoWidgets()[8]!, id: "x", type: "text" }], DEMO_INDICATORS);
    expect(custom.rest).toHaveLength(1);
    expect(isReferenceLayout(custom)).toBe(false);
    expect(isReferenceLayout(arrange(demoWidgets().slice(0, 6), DEMO_INDICATORS))).toBe(false);
  });
});

describe("splitBySex", () => {
  it("pairs female and male counts per age band in data order", () => {
    const bands = splitBySex([
      { x: "female_15_30", label: "Femmes, 15 - 30 ans", y: 520 },
      { x: "male_15_30", label: "Hommes, 15 - 30 ans", y: 610 },
      { x: "female_30_plus", label: "Femmes, 30 ans et plus", y: 637 },
      { x: "male_30_plus", label: "Hommes, 30 ans et plus", y: 880 },
    ]);
    expect(bands).toEqual([
      { key: "15_30", label: "15 - 30 ans", female: 520, male: 610 },
      { key: "30_plus", label: "30 ans et plus", female: 637, male: 880 },
    ]);
  });

  it("ignores hidden cells and keys it does not know", () => {
    expect(splitBySex([{ x: "other", y: 3 }, { x: "female_15_30", y: null }])).toEqual([]);
  });
});

describe("compareDays", () => {
  it("is sent for a key figure only", () => {
    const widget = { indicatorId: "i", groupBy: "none" as const, filters: {}, options: { compareDays: 7 } };
    expect(specToParams(buildSpec("p", widget, {}))).toMatchObject({ compareDays: "7" });
    expect(specToParams(buildSpec("p", { ...widget, groupBy: "time" }, {}))).not.toHaveProperty("compareDays");
    expect(specToParams(buildSpec("p", { ...widget, options: {} }, {}))).not.toHaveProperty("compareDays");
  });
});

describe("parseZone and formatIsoRange", () => {
  it("splits a zone written as hub and region", () => {
    expect(parseZone("Mahajanga · Boeny")).toEqual({ hub: "Mahajanga", region: "Boeny", text: "Mahajanga · Boeny" });
    expect(parseZone("Nord-ouest")).toEqual({ text: "Nord-ouest" });
    expect(parseZone("  ")).toBeNull();
  });

  it("writes the year once for a period inside one year", () => {
    expect(formatIsoRange("2026-03-02", "2026-06-02", "fr")).toBe("2 mars - 2 juin 2026");
    expect(formatIsoRange("2025-12-30", "2026-01-02", "fr")).toBe("30 décembre 2025 - 2 janvier 2026");
  });
});
