import type * as GeoJSON from "geojson";
import { describe, expect, it } from "vitest";
import { buildLegend, classIndex, computeBreaks, slotOf } from "./classify";
import { actionForKey, cycleFocus } from "./keynav";
import { formatCount, formatValue, isSuppressed, provisionalShareOf } from "./format";
import { geometryCentroid, mergeBbox, unitsFromFeatures } from "./geo";
import { COLORS, RAMP, contrastRatio, lightness, slotFor, textColorOn } from "./palette";
import { prepareChoropleth, prepareSymbols, resolveClassification } from "./prepare";
import { MAX_RADIUS, MIN_RADIUS, radiusFor, referenceCircles } from "./symbols";
import { buildMapStyle } from "./style";
import { ariaSort, sortRows, type TableRow } from "./table";
import { buildPeriods, indexAfterKey, nextPlayIndex, periodIndexFor, playbackInterval } from "./timeline";
import { exportFileName } from "./export";

describe("classification", () => {
  const values = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144];

  it("makes up to 6 classes with strictly increasing boundaries", () => {
    const breaks = computeBreaks(values, { method: "quantile", classes: 6 });
    expect(breaks.length).toBeLessThanOrEqual(5);
    expect(breaks.every((b, i) => i === 0 || b > (breaks[i - 1] as number))).toBe(true);
  });

  it("drops duplicate quantile boundaries when many values are equal", () => {
    expect(computeBreaks([0, 0, 0, 0, 0, 0, 0, 10], { method: "quantile", classes: 6 }).length).toBeLessThan(5);
    expect(computeBreaks([4, 4, 4], { method: "quantile", classes: 6 })).toEqual([]);
  });

  it("supports equal intervals and manual boundaries", () => {
    expect(computeBreaks([0, 100], { method: "equal", classes: 4 })).toEqual([25, 50, 75]);
    expect(computeBreaks(values, { method: "manual", classes: 3, breaks: [50, 10, 10] })).toEqual([10, 50]);
  });

  it("assigns the class of a value, null without data", () => {
    const breaks = [10, 50];
    expect(classIndex(0, breaks)).toBe(1);
    expect(classIndex(10, breaks)).toBe(2);
    expect(classIndex(49, breaks)).toBe(2);
    expect(classIndex(50, breaks)).toBe(3);
    expect(classIndex(null, breaks)).toBeNull();
    expect(slotOf(null, breaks)).toBe(0);
  });

  it("builds a legend with real numeric bounds", () => {
    const legend = buildLegend(values, [5, 21])!;
    expect(legend.bounds).toEqual([0, 5, 21, 144]);
    expect(legend.classes.map((c) => c.slot)).toEqual([1, 4, 6]);
    expect(buildLegend([], [])).toBeNull();
  });

  it("prefers the user choice, then the server, then the indicator", () => {
    const user = { method: "equal", classes: 3 } as const;
    const server = { method: "quantile", classes: 5 } as const;
    expect(resolveClassification(user, { classification: server }, null)).toBe(user);
    expect(resolveClassification(null, { classification: server }, { classification: user })).toBe(server);
    expect(resolveClassification(null, {}, { classification: user })).toBe(user);
    expect(resolveClassification(null, null, null)).toEqual({ method: "quantile", classes: 6 });
  });
});

describe("palette (R-NF-20)", () => {
  it("keeps the light ramp monotone in lightness with gaps of at least 9 L* points", () => {
    for (const theme of ["light", "dark"] as const) {
      const l = RAMP[theme].map(lightness);
      for (let i = 1; i < l.length; i++) {
        const gap = theme === "light" ? (l[i - 1] as number) - (l[i] as number) : (l[i] as number) - (l[i - 1] as number);
        expect(gap, `${theme} c${i}->c${i + 1}`).toBeGreaterThanOrEqual(9);
      }
    }
  });

  it("picks spaced slots when fewer classes are used", () => {
    expect([1, 2, 3].map((i) => slotFor(i, 3))).toEqual([1, 4, 6]);
    expect([1, 2, 3, 4, 5, 6].map((i) => slotFor(i, 6))).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("chooses a text colour with at least 4.5:1 on every ramp cell", () => {
    for (const color of RAMP.light) expect(contrastRatio(color, textColorOn(color))).toBeGreaterThanOrEqual(4.5);
    for (const color of RAMP.dark) expect(contrastRatio(color, textColorOn(color, "#000D29", "#FFFFFF"))).toBeGreaterThanOrEqual(4.5);
  });

  it("has an alert outline with at least 3:1 against the sea thanks to the white halo", () => {
    expect(contrastRatio(COLORS.light.danger, COLORS.light.halo)).toBeGreaterThanOrEqual(3);
  });
});

describe("proportional symbols", () => {
  it("uses area-proportional radii between 5 and 28 px", () => {
    expect(radiusFor(0, 100)).toBe(0);
    expect(radiusFor(100, 100)).toBe(MAX_RADIUS);
    expect(radiusFor(0.0001, 100)).toBeCloseTo(MIN_RADIUS, 1);
    expect(radiusFor(500, 100)).toBe(MAX_RADIUS);
    // area proportionality on the part above the minimum radius
    const r1 = radiusFor(25, 100) - MIN_RADIUS;
    const r2 = radiusFor(100, 100) - MIN_RADIUS;
    expect(r2 / r1).toBeCloseTo(2, 5);
  });

  it("gives three distinct reference circles", () => {
    const refs = referenceCircles(1000);
    expect(refs.map((r) => r.value)).toEqual([100, 400, 1000]);
    expect(referenceCircles(0)).toEqual([]);
  });

  it("builds one feature per site and flags dark classes, provisional rings and alerts", () => {
    const model = prepareSymbols(
      [
        { siteId: "a", name: "A", unitCode: "U1", lon: 46, lat: -15, value: 40, provisionalShare: 0.8, alertCount: 1, alertSeverity: "critical" },
        { siteId: "b", name: "B", unitCode: "U2", lon: 47, lat: -16, value: 10 },
        { siteId: "z", name: "Z", unitCode: "U2", lon: 47, lat: -16, value: 0 },
      ],
      { U1: { slot: 6, alert: 0, provisional: 0 }, U2: { slot: 1, alert: 0, provisional: 0 } },
    );
    expect(model.collection.features).toHaveLength(2);
    const a = model.collection.features[0]!.properties!;
    expect(a).toMatchObject({ onDark: 1, provHigh: 1, alert: 2, r: MAX_RADIUS });
    expect(model.collection.features[1]!.properties).toMatchObject({ onDark: 0, provHigh: 0, alert: 0 });
  });
});

describe("choropleth model", () => {
  const units = ["A", "B", "C"].map((code, i) => ({ code, name: code, centroid: [i, i] as [number, number], bbox: [i, i, i + 1, i + 1] as [number, number, number, number] }));
  it("maps values to slots, alerts and provisional flags; missing units get no data", () => {
    const model = prepareChoropleth(
      {
        indicatorId: "x", unit: "u", level: "district", day: "2026-07-01", asOf: "", stateBreakdown: {},
        items: [
          { unitCode: "A", value: 1, thresholdBreached: false },
          { unitCode: "B", value: 100, thresholdBreached: true, alertSeverity: "critical", alertCount: 2, provisionalShare: 1 },
        ],
      },
      units,
      { method: "equal", classes: 3 },
    );
    expect(model.states.A).toEqual({ slot: 1, alert: 0, provisional: 0 });
    expect(model.states.B).toEqual({ slot: 6, alert: 2, provisional: 1 });
    expect(model.states.C!.slot).toBe(0);
    expect(model.rows.find((r) => r.code === "B")!.alertCount).toBe(2);
    expect(model.noData).toBe(false);
  });
  it("reports an empty period", () => {
    expect(prepareChoropleth(undefined, units, { method: "quantile", classes: 6 }).noData).toBe(true);
  });
});

describe("time slider", () => {
  it("builds day, ISO week and month periods clamped to the range", () => {
    expect(buildPeriods("2026-07-01", "2026-07-05", "day")).toHaveLength(5);
    const weeks = buildPeriods("2026-07-01", "2026-07-20", "week"); // 1 July 2026 is a Wednesday
    expect(weeks.map((w) => [w.start, w.end])).toEqual([
      ["2026-07-01", "2026-07-05"],
      ["2026-07-06", "2026-07-12"],
      ["2026-07-13", "2026-07-19"],
      ["2026-07-20", "2026-07-20"],
    ]);
    const months = buildPeriods("2026-07-15", "2026-09-10", "month");
    expect(months.map((m) => [m.start, m.end])).toEqual([
      ["2026-07-15", "2026-07-31"],
      ["2026-08-01", "2026-08-31"],
      ["2026-09-01", "2026-09-10"],
    ]);
    expect(buildPeriods("2026-07-10", "2026-07-01", "day")).toEqual([]);
  });

  it("keeps the date when the step changes", () => {
    const weeks = buildPeriods("2026-07-01", "2026-09-30", "week");
    expect(periodIndexFor(weeks, "2026-07-15")).toBe(2);
    expect(periodIndexFor(weeks, "2030-01-01")).toBe(weeks.length - 1);
    expect(periodIndexFor(weeks, "2020-01-01")).toBe(0);
  });

  it("handles keyboard keys: arrows 1, pages 7, home and end, clamped", () => {
    expect(indexAfterKey("ArrowRight", 3, 10)).toBe(4);
    expect(indexAfterKey("ArrowLeft", 0, 10)).toBe(0);
    expect(indexAfterKey("PageUp", 5, 10)).toBe(9);
    expect(indexAfterKey("PageDown", 5, 10)).toBe(0);
    expect(indexAfterKey("Home", 5, 10)).toBe(0);
    expect(indexAfterKey("End", 5, 10)).toBe(9);
    expect(indexAfterKey("a", 5, 10)).toBeNull();
  });

  it("plays to the end then stops, faster at higher speed", () => {
    expect(nextPlayIndex(8, 10)).toEqual({ index: 9, done: true });
    expect(nextPlayIndex(2, 10)).toEqual({ index: 3, done: false });
    expect(nextPlayIndex(0, 1).done).toBe(true);
    expect(playbackInterval(4)).toBeLessThan(playbackInterval(1));
  });
});

describe("formatting and cohort suppression (R-NF-13)", () => {
  it("replaces small counts by '< 5' but keeps zero", () => {
    expect(isSuppressed(3)).toBe(true);
    expect(isSuppressed(0)).toBe(false);
    expect(isSuppressed(5)).toBe(false);
    expect(formatCount(3, "en")).toBe("< 5");
    expect(formatCount(0, "en")).toBe("0");
    expect(formatCount(2709, "en")).toBe("2,709");
    expect(formatCount(null, "fr")).toBe("-");
  });
  it("suppresses counts only, not rates", () => {
    expect(formatValue(3, "count", "en")).toBe("< 5");
    expect(formatValue(3.5, "rate", "en")).toBe("3.5");
  });
  it("computes the provisional share from the state breakdown", () => {
    expect(provisionalShareOf({ provisional: 20, under_review: 10, validated: 60, published: 10 })).toEqual({ total: 100, share: 0.3 });
    expect(provisionalShareOf({})).toEqual({ total: 0, share: 0 });
  });
});

describe("keyboard model", () => {
  it("maps keys to actions", () => {
    expect(actionForKey("ArrowLeft")).toMatchObject({ type: "pan", dx: -80 });
    expect(actionForKey("+")).toEqual({ type: "zoom", delta: 1 });
    expect(actionForKey("-")).toEqual({ type: "zoom", delta: -1 });
    expect(actionForKey("PageDown")).toEqual({ type: "focusNext" });
    expect(actionForKey("Enter")).toEqual({ type: "select" });
    expect(actionForKey("Tab")).toBeNull();
  });
  it("cycles the focus through units", () => {
    expect(cycleFocus(["a", "b", "c"], null, 1)).toBe("a");
    expect(cycleFocus(["a", "b", "c"], null, -1)).toBe("c");
    expect(cycleFocus(["a", "b", "c"], "c", 1)).toBe("a");
    expect(cycleFocus(["a", "b", "c"], "a", -1)).toBe("c");
    expect(cycleFocus([], "a", 1)).toBeNull();
  });
});

describe("table sorting", () => {
  const rows: TableRow[] = [
    { kind: "unit", id: "1", name: "D-10", value: 5, classIndex: 1, alert: 0, provisionalShare: 0.1 },
    { kind: "unit", id: "2", name: "D-2", value: null, classIndex: null, alert: 0, provisionalShare: 0 },
    { kind: "site", id: "3", name: "Site", value: 50, classIndex: null, alert: 2, provisionalShare: 0.9 },
  ];
  it("sorts names naturally and always puts missing values last", () => {
    expect(sortRows(rows, "name", "asc").map((r) => r.name)).toEqual(["D-2", "D-10", "Site"]);
    expect(sortRows(rows, "value", "desc").map((r) => r.id)).toEqual(["3", "1", "2"]);
    expect(sortRows(rows, "value", "asc").map((r) => r.id)).toEqual(["1", "3", "2"]);
    expect(sortRows(rows, "alert", "desc")[0]!.id).toBe("3");
  });
  it("exposes aria-sort", () => {
    expect(ariaSort("value", "value", "asc")).toBe("ascending");
    expect(ariaSort("value", "name", "asc")).toBe("none");
  });
});

describe("geometry", () => {
  const square: GeoJSON.Polygon = { type: "Polygon", coordinates: [[[0, 0], [4, 0], [4, 2], [0, 2], [0, 0]]] };
  it("computes centroid and units", () => {
    const c = geometryCentroid(square)!;
    expect(c[0]).toBeCloseTo(2);
    expect(c[1]).toBeCloseTo(1);
    const units = unitsFromFeatures({ type: "FeatureCollection", features: [{ type: "Feature", properties: { code: "X", name: "Ex", parentCode: "P" }, geometry: square }, { type: "Feature", properties: {}, geometry: square }] });
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ code: "X", name: "Ex", parentCode: "P", bbox: [0, 0, 4, 2] });
    expect(mergeBbox([[0, 0, 1, 1], [2, -1, 3, 0]])).toEqual([0, -1, 3, 1]);
  });
});

describe("map style (R-MP-9)", () => {
  it("references no external resource and draws the alert outline with a white halo", () => {
    const style = buildMapStyle({ theme: "light", boundaries: { kind: "geojson", data: { type: "FeatureCollection", features: [] } } });
    const text = JSON.stringify(style);
    expect(text).not.toMatch(/https?:\/\//);
    expect(style.glyphs).toBeUndefined();
    expect(style.sprite).toBeUndefined();
    const ids = style.layers.map((l) => l.id);
    expect(ids.indexOf("admin-alert-halo")).toBeLessThan(ids.indexOf("admin-alert"));
    expect(ids).toContain("site-circles");
    expect(ids).toContain("admin-nodata");
  });
  it("uses a vector source (PMTiles) with the source layer when requested", () => {
    const style = buildMapStyle({ theme: "dark", boundaries: { kind: "vector", url: "pmtiles:///tiles/a.pmtiles", sourceLayer: "district" } });
    expect(style.sources.admin).toMatchObject({ type: "vector", url: "pmtiles:///tiles/a.pmtiles" });
    expect(style.layers.find((l) => l.id === "admin-fill")).toMatchObject({ "source-layer": "district" });
  });
});

describe("export", () => {
  it("builds a safe file name", () => {
    expect(exportFileName("Mpox Cases/%", "2026-09-01")).toBe("mdp-map-mpox-cases-2026-09-01.png");
    expect(exportFileName("***", "2026-09-01")).toBe("mdp-map-map-2026-09-01.png");
  });
});
