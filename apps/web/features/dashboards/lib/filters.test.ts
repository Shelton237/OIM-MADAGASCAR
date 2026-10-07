import { describe, expect, it } from "vitest";
import { buildSpec, effectiveFilters, isConfigured, overriddenKeys, resolvePeriod, specToParams } from "./filters";

const NOW = new Date("2026-03-31T12:00:00Z");

describe("effectiveFilters (R-DB-4)", () => {
  it("inherits every global filter when the widget sets none", () => {
    const global = { period: { kind: "preset", preset: "last30" } as const, siteIds: ["s1"], validatedOnly: true };
    expect(effectiveFilters(global, {})).toEqual(global);
  });

  it("lets a widget filter override the global one, key by key", () => {
    const global = { siteIds: ["s1"], formId: "f1", period: { kind: "preset", preset: "last30" } as const };
    const widget = { siteIds: ["s2"], period: { kind: "range", from: "2026-01-01", to: "2026-01-31" } as const };
    const out = effectiveFilters(global, widget);
    expect(out.siteIds).toEqual(["s2"]);
    expect(out.period).toEqual({ kind: "range", from: "2026-01-01", to: "2026-01-31" });
    expect(out.formId).toBe("f1");
  });

  it("treats an empty list as an explicit override meaning all sites", () => {
    expect(effectiveFilters({ siteIds: ["s1"] }, { siteIds: [] }).siteIds).toEqual([]);
    expect(overriddenKeys({ siteIds: [], formId: undefined })).toEqual(["siteIds"]);
  });
});

describe("resolvePeriod", () => {
  it("resolves presets relative to now", () => {
    expect(resolvePeriod({ kind: "preset", preset: "last7" }, NOW)).toEqual({ from: "2026-03-25", to: "2026-03-31" });
    expect(resolvePeriod({ kind: "preset", preset: "all" }, NOW)).toEqual({});
  });
  it("keeps explicit ranges and ignores blanks", () => {
    expect(resolvePeriod({ kind: "range", from: "2026-01-01", to: "" }, NOW)).toEqual({ from: "2026-01-01", to: undefined });
  });
});

describe("buildSpec and specToParams", () => {
  it("merges filters and drops empty values", () => {
    const spec = buildSpec(
      "p1",
      { indicatorId: "i1", groupBy: "time", step: "week", filters: { siteIds: ["s2"] } },
      { period: { kind: "preset", preset: "last7" }, siteIds: ["s1"], fields: [{ field: "transport", op: "eq", values: ["bus"] }] },
      NOW,
    );
    expect(spec).toMatchObject({ projectId: "p1", indicatorId: "i1", step: "week", siteIds: ["s2"], from: "2026-03-25" });
    const params = specToParams(spec);
    expect(params.siteIds).toBe("s2");
    expect(JSON.parse(params.fields as string)).toEqual([{ field: "transport", op: "eq", values: ["bus"] }]);
    expect(params).not.toHaveProperty("adminUnitIds");
  });
  it("only sends the group field when grouping by field", () => {
    const spec = buildSpec("p1", { indicatorId: "i", groupBy: "site", groupField: "x", filters: {} }, {}, NOW);
    expect(spec.groupField).toBeUndefined();
  });
});

describe("isConfigured", () => {
  it("requires an indicator for data widgets only", () => {
    expect(isConfigured({ type: "keyFigure" })).toBe(false);
    expect(isConfigured({ type: "keyFigure", indicatorId: "i" })).toBe(true);
    expect(isConfigured({ type: "text" })).toBe(true);
  });
});
