import { describe, expect, it } from "vitest";
import { trendOf, validatedPercent } from "./brief";

describe("trendOf", () => {
  it("reads a change of less than one point as stable", () => {
    expect(trendOf(0.4)).toBe("flat");
    expect(trendOf(-0.9)).toBe("flat");
    expect(trendOf(0)).toBe("flat");
  });
  it("names the direction of a real change", () => {
    expect(trendOf(12.5)).toBe("up");
    expect(trendOf(-2)).toBe("down");
  });
  it("says nothing without a comparison", () => {
    expect(trendOf(null)).toBeNull();
    expect(trendOf(undefined)).toBeNull();
    expect(trendOf(Number.NaN)).toBeNull();
  });
});

describe("validatedPercent", () => {
  it("is the complement of the provisional share, never 100 % while something is provisional", () => {
    expect(validatedPercent(0)).toBe(100);
    expect(validatedPercent(0.001)).toBe(99);
    expect(validatedPercent(0.25)).toBe(75);
    expect(validatedPercent(null)).toBe(100);
  });
});
