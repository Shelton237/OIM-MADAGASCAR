import { describe, expect, it } from "vitest";
import { hoursSince, largestRemainder, provisionalPercent, sampleStatus } from "./format";
import { localized } from "./localized";
import { move, newWidget, resize } from "./widgets";

describe("largestRemainder", () => {
  it("always sums to 100", () => {
    for (const input of [[1, 1, 1], [38, 62], [33, 33, 34, 1], [5, 3, 2, 7, 11]]) {
      expect(largestRemainder(input).reduce((a, b) => a + b, 0)).toBe(100);
    }
  });
  it("returns zeros for an empty total", () => {
    expect(largestRemainder([0, 0])).toEqual([0, 0]);
  });
});

describe("sampleStatus (R-NF-13)", () => {
  it("hides under the floor and warns under 30", () => {
    expect(sampleStatus(4)).toBe("suppressed");
    expect(sampleStatus(23)).toBe("low");
    expect(sampleStatus(30)).toBe("ok");
    expect(sampleStatus(10, 10)).toBe("low");
  });
});

describe("provisionalPercent", () => {
  it("never shows a non-zero share as zero", () => {
    expect(provisionalPercent(0.001)).toBe(1);
    expect(provisionalPercent(0)).toBe(0);
    expect(provisionalPercent(0.123)).toBe(12);
  });
});

describe("hoursSince", () => {
  it("counts whole hours", () => {
    expect(hoursSince("2026-03-01T00:00:00Z", new Date("2026-03-03T01:30:00Z"))).toBe(49);
    expect(hoursSince(null)).toBeNull();
  });
});

describe("widget layout helpers", () => {
  it("moves and resizes within bounds", () => {
    expect(move(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(move(["a", "b"], 0, -1)).toEqual(["a", "b"]);
    const w = newWidget("keyFigure");
    expect(resize(w, -1).layout.w).toBe(3);
    expect(resize(w, 1).layout.w).toBe(4);
  });
  it("creates widgets with unique ids and no indicator", () => {
    const a = newWidget("bar");
    const b = newWidget("bar");
    expect(a.id).not.toBe(b.id);
    expect(a.indicatorId).toBeUndefined();
  });
});

describe("localized", () => {
  it("falls back across languages", () => {
    expect(localized({ fr: "Entrées" }, "en")).toBe("Entrées");
    expect(localized({ fr: "A", en: "B" }, "en")).toBe("B");
    expect(localized("plain", "fr")).toBe("plain");
    expect(localized(undefined, "fr", "x")).toBe("x");
  });
});
