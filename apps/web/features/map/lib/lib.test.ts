import { readFileSync } from "node:fs";
import { join } from "node:path";
import type * as GeoJSON from "geojson";
import { describe, expect, it } from "vitest";
import type { FlowsResponse } from "../api/types";
import { buildLegend, classIndex, computeBreaks, slotOf } from "./classify";
import { H, HOME_VIEW, W, arcGeometry, clampView, clusterPoints, fitBox, flowOpacity, flowSamples, flowWidth, particleSeconds, project, shapeOf, symbolPath, unproject, viewBox, zoomAround } from "./flowmap";
import { changeRatio, flowData, formatChange, siteTotals, unitFlowSummary } from "./flows";
import { actionForKey, cycleFocus } from "./keynav";
import { formatCount, formatValue, isSuppressed, provisionalShareOf } from "./format";
import { geometryCentroid, mergeBbox, territoryBbox, unitsFromFeatures } from "./geo";
import { FALLBACK_MAP_COLORS, LIGHT_TOKEN_VALUES, MAP_TOKENS, contrastRatio, inlineCssVars, lightness, rampToken, slotFor } from "./palette";
import { breaksFor, prepareChoropleth, prepareSymbols, resolveClassification } from "./prepare";
import { MAX_RADIUS, MIN_RADIUS, radiusFor, referenceCircles } from "./symbols";
import { buildMapStyle } from "./style";
import { ariaSort, sortFlowRows, sortRows, type TableRow } from "./table";
import { buildPeriods, indexAfterKey, nextPlayIndex, periodIndexFor, periodsWithDates, playbackInterval, sumByPeriod } from "./timeline";
import { exportFileName } from "./export";

describe("classification", () => {
  const values = [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144];

  it("makes up to 5 classes (the token ramp) with strictly increasing boundaries", () => {
    const breaks = computeBreaks(values, { method: "quantile", classes: 6 });
    expect(breaks.length).toBeLessThanOrEqual(4);
    expect(breaks.every((b, i) => i === 0 || b > (breaks[i - 1] as number))).toBe(true);
  });

  it("drops duplicate quantile boundaries when many values are equal", () => {
    expect(computeBreaks([0, 0, 0, 0, 0, 0, 0, 10], { method: "quantile", classes: 5 }).length).toBeLessThan(4);
    expect(computeBreaks([4, 4, 4], { method: "quantile", classes: 5 })).toEqual([]);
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
    expect(legend.classes.map((c) => c.slot)).toEqual([1, 3, 5]);
    expect(buildLegend([], [])).toBeNull();
  });

  it("prefers the user choice, then the server, then the indicator", () => {
    const user = { method: "equal", classes: 3 } as const;
    const server = { method: "quantile", classes: 5 } as const;
    expect(resolveClassification(user, { classification: server }, null)).toBe(user);
    expect(resolveClassification(null, { classification: server }, { classification: user })).toBe(server);
    expect(resolveClassification(null, {}, { classification: user })).toBe(user);
    expect(resolveClassification(null, null, null)).toEqual({ method: "quantile", classes: 5 });
  });

  it("uses the boundaries the server computed over every period, and computes a user choice on the period", () => {
    expect(breaksFor([1, 2, 3], { method: "quantile", classes: 5, breaks: [10, 20, 40, 80] })).toEqual([10, 20, 40, 80]);
    // Too many server boundaries for the 5-colour ramp: the classes are computed again.
    expect(breaksFor(values, { method: "quantile", classes: 6, breaks: [1, 2, 3, 4, 5] }).length).toBeLessThanOrEqual(4);
    expect(breaksFor([0, 100], { method: "equal", classes: 4 })).toEqual([25, 50, 75]);
  });
});

/** Values of the hex tokens per theme block of tokens.css (light, explicit dark, automatic dark). */
function tokenBlocks(): Record<"light" | "dark" | "auto", Record<string, string>> {
  const css = readFileSync(join(process.cwd(), "features", "shell", "styles", "tokens.css"), "utf8");
  const block = (start: string) => {
    const from = css.indexOf(start);
    const body = css.slice(from, css.indexOf("}", from));
    return Object.fromEntries(Array.from(body.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g), (m) => [m[1] as string, (m[2] as string).toLowerCase()]));
  };
  return { light: block(":root {"), dark: block(':root[data-theme="dark"]'), auto: block(":root:not([data-theme])") };
}

describe("map tokens and palette (R-NF-20)", () => {
  const blocks = tokenBlocks();
  const mapTokens = [...Object.values(MAP_TOKENS).filter((t) => t.startsWith("--map-")), ...[1, 2, 3, 4, 5].map(rampToken)];

  it("define every map token in the light, explicit dark and automatic dark themes, the automatic one equal to the explicit one", () => {
    expect(mapTokens).toHaveLength(18);
    for (const token of mapTokens) {
      expect(blocks.light[token], `light ${token}`).toMatch(/^#/);
      expect(blocks.dark[token], `dark ${token}`).toMatch(/^#/);
      expect(blocks.auto[token], `auto ${token}`).toBe(blocks.dark[token]);
    }
  });

  it("mirror the light tokens in the fallback used by the export", () => {
    for (const token of mapTokens) expect(LIGHT_TOKEN_VALUES[token]?.toLowerCase(), token).toBe(blocks.light[token]);
  });

  it("keep the ramp ordered in lightness with gaps of at least 9 L* points, its first class apart from the land", () => {
    for (const theme of ["light", "dark"] as const) {
      const t = blocks[theme];
      const l = [1, 2, 3, 4, 5].map((i) => lightness(t[rampToken(i)] as string));
      for (let i = 1; i < l.length; i++) {
        const gap = theme === "light" ? (l[i - 1] as number) - (l[i] as number) : (l[i] as number) - (l[i - 1] as number);
        expect(gap, `${theme} c${i}->c${i + 1}`).toBeGreaterThanOrEqual(9);
      }
      expect(Math.abs(lightness(t["--map-land"] as string) - (l[0] as number)), `${theme} land vs c1`).toBeGreaterThanOrEqual(9);
    }
  });

  it("give labels, flows, symbols, coast and alert halo the contrast they need in both themes", () => {
    for (const theme of ["light", "dark"] as const) {
      const t = blocks[theme];
      const land = t["--map-land"] as string;
      const sea = t["--map-sea"] as string;
      // Text >= 4.5:1: label ink on its halo and on the land.
      expect(contrastRatio(t["--map-label-ink"] as string, t["--map-label-halo"] as string), `${theme} label`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t["--map-label-ink"] as string, land), `${theme} label on land`).toBeGreaterThanOrEqual(4.5);
      // Graphics >= 3:1 against the land (flows, symbol outline) or the sea (coast).
      for (const token of ["--map-flow-in", "--map-flow-out", "--map-poe-stroke"]) expect(contrastRatio(t[token] as string, land), `${theme} ${token}`).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(t["--map-coast"] as string, sea), `${theme} coast`).toBeGreaterThanOrEqual(3);
      // Alert outline: the danger line is bordered by its halo (>= 3:1), and the halo stands out from the strongest class.
      expect(contrastRatio(t["--danger"] as string, t["--map-alert-halo"] as string), `${theme} danger on halo`).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(t["--map-alert-halo"] as string, t["--map-ramp-5"] as string), `${theme} halo`).toBeGreaterThanOrEqual(3);
    }
  });

  it("keep entries and exits apart in colour too (they also differ by dashes and arrowheads)", () => {
    for (const theme of ["light", "dark"] as const) expect(blocks[theme]["--map-flow-in"]).not.toBe(blocks[theme]["--map-flow-out"]);
  });

  it("picks spaced slots when fewer classes are used", () => {
    expect([1, 2, 3].map((i) => slotFor(i, 3))).toEqual([1, 3, 5]);
    expect([1, 2, 3, 4, 5].map((i) => slotFor(i, 5))).toEqual([1, 2, 3, 4, 5]);
    expect(FALLBACK_MAP_COLORS.ramp).toHaveLength(5);
  });

  it("inlines token values in a serialized SVG for the export", () => {
    const svg = '<path style="fill: var(--map-ramp-3); stroke: var(--map-coast)"/><rect style="fill: var(--unknown, #123456)"/>';
    const out = inlineCssVars(svg, LIGHT_TOKEN_VALUES, null);
    expect(out).toContain(`fill: ${LIGHT_TOKEN_VALUES["--map-ramp-3"]}`);
    expect(out).toContain(`stroke: ${LIGHT_TOKEN_VALUES["--map-coast"]}`);
    expect(out).toContain("fill: #123456");
  });
});

describe("proportional symbols", () => {
  it("uses area-proportional radii, the smallest raised to the minimum", () => {
    expect(radiusFor(0, 100)).toBe(0);
    expect(radiusFor(100, 100)).toBe(MAX_RADIUS);
    expect(radiusFor(0.0001, 100)).toBe(MIN_RADIUS);
    expect(radiusFor(500, 100)).toBe(MAX_RADIUS);
    // Area proportional to the value: a quarter of the value gives half the radius.
    expect(radiusFor(100, 100) / radiusFor(25, 100)).toBeCloseTo(2, 5);
  });

  it("gives three distinct reference circles", () => {
    const refs = referenceCircles(1000);
    expect(refs.map((r) => r.value)).toEqual([100, 400, 1000]);
    expect(referenceCircles(0)).toEqual([]);
  });

  it("builds one feature per site with its shape, and flags dark classes, provisional rings and alerts", () => {
    const model = prepareSymbols(
      [
        { siteId: "a", name: "A", unitCode: "U1", lon: 46, lat: -15, value: 40, provisionalShare: 0.8, alertCount: 1, alertSeverity: "critical", symbol: "airport" },
        { siteId: "b", name: "B", unitCode: "U2", lon: 47, lat: -16, value: 10 },
        { siteId: "z", name: "Z", unitCode: "U2", lon: 47, lat: -16, value: 0 },
      ],
      { U1: { slot: 5, nodata: 0, alert: 0, provisional: 0 }, U2: { slot: 1, nodata: 0, alert: 0, provisional: 0 } },
    );
    expect(model.collection.features).toHaveLength(2);
    const a = model.collection.features[0]!.properties!;
    expect(a).toMatchObject({ onDark: 1, provHigh: 1, alert: 2, r: MAX_RADIUS, symbol: "airport" });
    expect(model.collection.features[1]!.properties).toMatchObject({ onDark: 0, provHigh: 0, alert: 0, symbol: "circle" });
  });
});

describe("choropleth model", () => {
  const units = ["A", "B", "C"].map((code, i) => ({ code, name: code, centroid: [i, i] as [number, number], bbox: [i, i, i + 1, i + 1] as [number, number, number, number] }));
  it("maps values to slots, alerts and provisional flags; a count without record is zero flow", () => {
    const model = prepareChoropleth(
      {
        indicatorId: "x",
        unit: "u",
        level: "district",
        day: "2026-07-01",
        asOf: "",
        stateBreakdown: {},
        items: [
          { unitCode: "A", value: 1, previousValue: 4, thresholdBreached: false },
          { unitCode: "B", value: 100, thresholdBreached: true, alertSeverity: "critical", alertCount: 2, provisionalShare: 1 },
        ],
      },
      units,
      { method: "equal", classes: 3 },
    );
    expect(model.states.A).toEqual({ slot: 1, nodata: 0, alert: 0, provisional: 0 });
    expect(model.states.B).toEqual({ slot: 5, nodata: 0, alert: 2, provisional: 1 });
    expect(model.states.C).toMatchObject({ slot: 0, nodata: 0 });
    expect(model.rows.find((r) => r.code === "B")!.alertCount).toBe(2);
    expect(model.rows.find((r) => r.code === "A")!.previousValue).toBe(4);
    expect(model.noData).toBe(false);
  });
  it("hatches missing rates, and every unit of an empty period", () => {
    const rate = prepareChoropleth(
      { indicatorId: "x", unit: "%", level: "district", day: "2026-07-01", asOf: "", stateBreakdown: {}, items: [{ unitCode: "A", value: 12, thresholdBreached: false }] },
      units,
      { method: "quantile", classes: 5 },
      "rate",
    );
    expect(rate.states.B).toMatchObject({ slot: 0, nodata: 1 });
    const empty = prepareChoropleth(undefined, units, { method: "quantile", classes: 5 });
    expect(empty.noData).toBe(true);
    expect(Object.values(empty.states).every((s) => s.nodata === 1)).toBe(true);
  });
  it("colours the units with the classes printed in the legend (one classification for both)", () => {
    const items = [3, 8, 15, 40, 90, 160, 400].map((value, i) => ({ unitCode: `U${i}`, value, thresholdBreached: false }));
    const many = items.map((it, i) => ({ code: it.unitCode, name: it.unitCode, centroid: [i, i] as [number, number], bbox: [i, i, i + 1, i + 1] as [number, number, number, number] }));
    const model = prepareChoropleth({ indicatorId: "x", unit: "u", level: "region", day: "2026-07-01", asOf: "", stateBreakdown: {}, items }, many, { method: "quantile", classes: 5 });
    const legend = model.legend!;
    for (const it of items) {
      const cls = legend.classes.find((c, k) => it.value >= c.from && (k === legend.classes.length - 1 ? it.value <= c.to : it.value < c.to))!;
      expect(model.states[it.unitCode]!.slot, it.unitCode).toBe(cls.slot);
    }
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

  it("plays to the end then stops: 150 ms per period at 1x, faster at higher speed", () => {
    expect(nextPlayIndex(8, 10)).toEqual({ index: 9, done: true });
    expect(nextPlayIndex(2, 10)).toEqual({ index: 3, done: false });
    expect(nextPlayIndex(0, 1).done).toBe(true);
    expect(playbackInterval(1)).toBe(150);
    expect(playbackInterval(4)).toBeLessThan(playbackInterval(2));
  });

  it("sums the daily values of the histogram per period and finds the periods with alerts", () => {
    const weeks = buildPeriods("2026-07-01", "2026-07-20", "week");
    const daily = [
      { date: "2026-07-01", value: 2 },
      { date: "2026-07-05", value: 3 },
      { date: "2026-07-06", value: 10 },
      { date: "2026-07-20", value: 1 },
    ];
    expect(sumByPeriod(daily, weeks)).toEqual([5, 10, 0, 1]);
    expect(sumByPeriod(undefined, weeks)).toBeNull();
    expect([...periodsWithDates(["2026-07-07", "2026-08-30"], weeks)]).toEqual([1]);
  });
});

describe("flow map geometry", () => {
  it("projects and unprojects", () => {
    const [lon, lat] = unproject(project([46.3, -15.7]));
    expect(lon).toBeCloseTo(46.3, 6);
    expect(lat).toBeCloseTo(-15.7, 6);
  });

  it("bends arcs to opposite sides for opposite directions and trims the end for the arrowhead", () => {
    const a = { x: 0, y: 0 };
    const b = { x: 100, y: 0 };
    const there = arcGeometry(a, b, 0.2);
    const back = arcGeometry(b, a, 0.2);
    expect(Math.sign(there.mid.y)).toBe(-Math.sign(back.mid.y));
    const trimmed = arcGeometry(a, b, 0.2, 0, 10);
    expect(Math.hypot(trimmed.tip.x - b.x, trimmed.tip.y - b.y)).toBeCloseTo(10, 5);
  });

  it("scales the arc width on a fixed maximum, the same volume always giving the same width", () => {
    expect(flowWidth(0, 100)).toBe(0);
    expect(flowWidth(100, 100)).toBe(11);
    expect(flowWidth(25, 100)).toBeLessThan(flowWidth(50, 100));
    expect(flowWidth(500, 100)).toBe(11);
    expect(flowOpacity(100, 100)).toBeGreaterThan(flowOpacity(1, 100));
    expect(particleSeconds(100, 100)).toBeLessThan(particleSeconds(1, 100));
    expect(flowSamples(300).map((s) => s.value)).toEqual([30, 120, 300]);
    expect(flowSamples(0)).toEqual([]);
  });

  it("draws equal-area symbols whose shape tells the type", () => {
    expect(shapeOf("airport")).toBe("triangle");
    expect(shapeOf("port")).toBe("diamond");
    expect(shapeOf("bus")).toBe("square");
    expect(shapeOf(undefined)).toBe("circle");
    // A square of the same area as a circle of radius 10 has a side of 10 * sqrt(pi).
    expect(symbolPath("square", 0, 0, 10)).toContain(`h${(10 * Math.sqrt(Math.PI)).toFixed(2)}`);
    expect(symbolPath("circle", 0, 0, 5)).toMatch(/^M-5\.00 0\.00a5\.00/);
  });

  it("groups close points into one hub and separates them once zoomed in", () => {
    const pts = [
      { id: "a", x: 0, y: 0, value: 5 },
      { id: "b", x: 2, y: 1, value: 9 },
      { id: "c", x: 50, y: 50, value: 1 },
    ];
    expect(clusterPoints(pts, 10).map((g) => g.map((p) => p.id))).toEqual([["b", "a"], ["c"]]);
    expect(clusterPoints(pts, 10 / 8)).toHaveLength(3);
  });

  it("zooms around the cursor, clamps the view and fits a box", () => {
    const p = { x: 100, y: 200 };
    const before = viewBox(HOME_VIEW);
    const after = viewBox(zoomAround(HOME_VIEW, 2, p));
    // The point under the cursor keeps its place in the view box.
    expect((p.x - after.x) / after.w).toBeCloseTo((p.x - before.x) / before.w, 6);
    expect((p.y - after.y) / after.h).toBeCloseTo((p.y - before.y) / before.h, 6);
    expect(clampView({ cx: 1e6, cy: -1e6, scale: 1000 })).toEqual({ cx: W * 1.5, cy: -H * 0.25, scale: 24 });
    const fit = fitBox(10, 10, 20, 20, 0.5);
    expect(fit.cx).toBe(15);
    expect(fit.scale).toBe(24);
  });
});

describe("origin-destination flows", () => {
  const response = (direction: "in" | "out", extra: Partial<FlowsResponse> = {}): FlowsResponse => ({
    direction,
    level: "region",
    indicatorId: "x",
    from: "2026-06-02",
    to: "2026-06-02",
    previousFrom: "2026-06-01",
    previousTo: "2026-06-01",
    items: [
      { originCode: direction === "in" ? "A" : null, destCode: direction === "out" ? "A" : null, siteId: "s1", name: "A", value: 60, previousValue: 50, suppressed: false },
      { originCode: direction === "in" ? "A" : null, destCode: direction === "out" ? "A" : null, siteId: "s2", name: "A", value: 20, previousValue: 30, suppressed: false },
      { originCode: direction === "in" ? "B" : null, destCode: direction === "out" ? "B" : null, siteId: "s1", name: "B", value: null, previousValue: null, suppressed: true },
    ],
    abroad: [{ key: "XX", label: "Autres pays", value: 20, previousValue: 0, suppressed: false }],
    unplaced: 0,
    total: 103,
    previousTotal: 80,
    scaleMax: 90,
    minCount: 5,
    asOf: null,
    provisionalShare: 0,
    ...extra,
  });

  it("never draws a suppressed pair and keeps other countries apart", () => {
    expect(flowData(response("in")).map((d) => [d.unitCode, d.abroadKey, d.siteId, d.value])).toEqual([
      ["A", null, "s1", 60],
      ["A", null, "s2", 20],
      [null, "XX", null, 20],
    ]);
    expect(flowData(null)).toEqual([]);
  });

  it("summarises entries and exits of a unit with their share and the previous period", () => {
    const s = unitFlowSummary("A", response("in"), response("out", { total: 200 }));
    expect(s).toMatchObject({ entries: 80, exits: 80, previousEntries: 80, previousExits: 80, partial: false });
    expect(s.entriesShare).toBeCloseTo(80 / 103, 6);
    expect(s.exitsShare).toBeCloseTo(0.4, 6);
    // A pair below the minimal cell size: the total of the unit is not given.
    expect(unitFlowSummary("B", response("in"), null)).toMatchObject({ entries: null, partial: true });
    expect(unitFlowSummary("Z", response("in"), null)).toMatchObject({ entries: 0, partial: false });
    expect(siteTotals(response("in")).get("s1")).toBe(60);
  });

  it("prints a change with a sign and an arrow, never colour alone", () => {
    expect(formatChange(108, 100, "en")).toEqual({ text: "▲ +8%", trend: "up" });
    expect(formatChange(88, 100, "en")).toEqual({ text: "▼ -12%", trend: "down" });
    expect(formatChange(100, 100, "en")).toEqual({ text: "= 0%", trend: "flat" });
    expect(formatChange(5, 0, "fr")).toBe("fresh");
    expect(formatChange(5, null, "fr")).toBeNull();
    expect(changeRatio(150, 100)).toBe(0.5);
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
    { kind: "unit", id: "1", name: "D-10", value: 5, classIndex: 1, alert: 0, provisionalShare: 0.1, entries: 30, exits: null },
    { kind: "unit", id: "2", name: "D-2", value: null, classIndex: null, alert: 0, provisionalShare: 0, entries: 0, exits: 4 },
    { kind: "site", id: "3", name: "Site", value: 50, classIndex: null, alert: 2, provisionalShare: 0.9 },
  ];
  it("sorts names naturally and always puts missing values last", () => {
    expect(sortRows(rows, "name", "asc").map((r) => r.name)).toEqual(["D-2", "D-10", "Site"]);
    expect(sortRows(rows, "value", "desc").map((r) => r.id)).toEqual(["3", "1", "2"]);
    expect(sortRows(rows, "value", "asc").map((r) => r.id)).toEqual(["1", "3", "2"]);
    expect(sortRows(rows, "alert", "desc")[0]!.id).toBe("3");
    expect(sortRows(rows, "entries", "desc").map((r) => r.id)).toEqual(["1", "2", "3"]);
    expect(sortRows(rows, "exits", "desc").map((r) => r.id)).toEqual(["2", "1", "3"]);
  });
  it("sorts flows by value and by change, unknown last", () => {
    const flowRows = [
      { id: "a", direction: "in" as const, origin: "Boeny", destination: "Hub", value: 100, previous: 50, unitCode: "B" },
      { id: "b", direction: "in" as const, origin: "Analamanga", destination: "Hub", value: null, previous: 10, unitCode: "A" },
      { id: "c", direction: "out" as const, origin: "Hub", destination: "Diana", value: 30, previous: 60, unitCode: "D" },
    ];
    expect(sortFlowRows(flowRows, "value", "desc").map((r) => r.id)).toEqual(["a", "c", "b"]);
    expect(sortFlowRows(flowRows, "change", "asc").map((r) => r.id)).toEqual(["c", "a", "b"]);
    expect(sortFlowRows(flowRows, "origin", "asc").map((r) => r.id)).toEqual(["b", "a", "c"]);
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

  it("frames the units that hold the monitoring points of a project, by code then by position, and nothing without a place", () => {
    const units = [
      { code: "A", bbox: [0, 0, 4, 4] as [number, number, number, number] },
      { code: "B", bbox: [4, 0, 8, 4] as [number, number, number, number] },
      { code: "BIG", bbox: [0, 0, 20, 20] as [number, number, number, number] },
      { code: "FAR", bbox: [30, 30, 34, 34] as [number, number, number, number] },
    ];
    // One zone, found by the code of the unit.
    expect(territoryBbox(units, [{ unitCode: "A", lon: 1, lat: 1 }])).toEqual([0, 0, 4, 4]);
    // The code is of another level: the smallest unit that contains the point is kept, not the widest.
    expect(territoryBbox(units, [{ unitCode: "commune-x", lon: 5, lat: 1 }])).toEqual([4, 0, 8, 4]);
    // A project over several zones is framed as a whole.
    expect(territoryBbox(units, [{ unitCode: "A" }, { unitCode: "FAR" }])).toEqual([0, 0, 34, 34]);
    // No coordinates and no known unit, or no point at all: no frame, the country is kept.
    expect(territoryBbox(units, [{ unitCode: null, lon: null, lat: null }])).toBeNull();
    expect(territoryBbox(units, [])).toBeNull();
  });
});

describe("map style (R-MP-9)", () => {
  it("references no external resource, takes its colours from the tokens and draws the alert outline with a halo", () => {
    const style = buildMapStyle({ theme: "light", boundaries: { kind: "geojson", data: { type: "FeatureCollection", features: [] } } });
    const text = JSON.stringify(style);
    expect(text).not.toMatch(/https?:\/\//);
    expect(style.glyphs).toBeUndefined();
    expect(style.sprite).toBeUndefined();
    const ids = style.layers.map((l) => l.id);
    expect(ids.indexOf("admin-alert-halo")).toBeLessThan(ids.indexOf("admin-alert"));
    expect(ids).toContain("site-circles");
    expect(ids).toContain("admin-nodata");
    expect(text).toContain(FALLBACK_MAP_COLORS.ramp[4] as string);
    const custom = buildMapStyle({ theme: "dark", colors: { ...FALLBACK_MAP_COLORS, sea: "#010203" }, boundaries: { kind: "geojson", data: { type: "FeatureCollection", features: [] } } });
    expect(custom.layers[0]).toMatchObject({ paint: { "background-color": "#010203" } });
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
