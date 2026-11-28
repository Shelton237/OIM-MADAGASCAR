import { describe, expect, it } from "vitest";
import { buildSpec, effectiveFilters, isConfigured, mapWindow, overriddenKeys, resolvePeriod, roundScope, scopePeriod, specToParams } from "./filters";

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

describe("round scope", () => {
  const ROUND_1 = { from: "2026-01-01", to: "2026-01-31" };
  const ROUND_2 = { from: "2026-02-01", to: "2026-02-28" };

  it("restricts nothing without a round, or when the round has no dates", () => {
    expect(scopePeriod({ from: "2025-12-01", to: "2026-03-31" }, null)).toEqual({ from: "2025-12-01", to: "2026-03-31" });
    expect(roundScope(null)).toBeNull();
    expect(roundScope({ from: "2026-01-01" })).toBeNull();
    expect(roundScope(ROUND_1)).toEqual(ROUND_1);
  });

  it("keeps only the days of the period that belong to the round", () => {
    expect(scopePeriod({}, ROUND_1)).toEqual(ROUND_1);
    expect(scopePeriod({ from: "2025-12-15", to: "2026-01-10" }, ROUND_1)).toEqual({ from: "2026-01-01", to: "2026-01-10" });
    expect(scopePeriod({ from: "2026-01-20" }, ROUND_1)).toEqual({ from: "2026-01-20", to: "2026-01-31" });
  });

  it("never returns days of another round: a period outside the round falls back on the round", () => {
    expect(scopePeriod({ from: "2026-03-01", to: "2026-03-31" }, ROUND_1)).toEqual(ROUND_1);
    // The figure "of the day" follows the round: its last day.
    expect(scopePeriod({ from: "2026-03-31", to: "2026-03-31" }, ROUND_1)).toEqual({ from: "2026-01-31", to: "2026-01-31" });
  });

  it("gives two rounds two different queries for the same widget, whatever the widget's own period", () => {
    const widget = { indicatorId: "i1", groupBy: "none" as const, filters: { period: { kind: "preset" as const, preset: "all" as const } } };
    const global = { period: { kind: "range" as const, from: "2026-01-01", to: "2026-02-28" } };
    const all = buildSpec("p1", widget, global, NOW);
    const first = buildSpec("p1", widget, global, NOW, ROUND_1);
    const second = buildSpec("p1", widget, global, NOW, ROUND_2);
    expect([all.from, all.to]).toEqual([undefined, undefined]);
    expect([first.from, first.to]).toEqual(["2026-01-01", "2026-01-31"]);
    expect([second.from, second.to]).toEqual(["2026-02-01", "2026-02-28"]);
  });

  it("gives a map the same window as the figures: the period of the view inside the round, or nothing to restrict", () => {
    const round = { from: "2026-03-02", to: "2026-03-31" };
    const now = new Date("2026-03-20T12:00:00Z");
    // A range inside the round is kept; one that overlaps is cut to the round.
    expect(mapWindow({ kind: "range", from: "2026-03-10", to: "2026-03-15" }, round, now)).toEqual({ from: "2026-03-10", to: "2026-03-15" });
    expect(mapWindow({ kind: "range", from: "2026-02-01", to: "2026-03-15" }, round, now)).toEqual({ from: "2026-03-02", to: "2026-03-15" });
    // A preset is relative to today, as for the widgets.
    expect(mapWindow({ kind: "preset", preset: "last7" }, null, now)).toEqual({ from: "2026-03-14", to: "2026-03-20" });
    // "All" without a round, or no period at all, restricts nothing; with a round, the round applies.
    expect(mapWindow({ kind: "preset", preset: "all" }, null, now)).toBeNull();
    expect(mapWindow(undefined, null, now)).toBeNull();
    expect(mapWindow(undefined, round, now)).toEqual(round);
    // An open-ended range without a round cannot bound the map.
    expect(mapWindow({ kind: "range", from: "2026-03-10", to: "" }, null, now)).toBeNull();
  });
});