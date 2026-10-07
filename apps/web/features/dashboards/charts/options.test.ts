import { describe, expect, it } from "vitest";
import { TIME_SERIES } from "../mocks/fixtures";
import { barOption, donutOption, donutShares, gaugeOption, timeSeriesOption, type OptionContext } from "./options";
import { FALLBACK_COLORS } from "./theme";

const ctx: OptionContext = {
  colors: FALLBACK_COLORS,
  locale: "fr",
  formatNumber: (n) => String(n),
  formatDate: (d) => d,
  suppressedLabel: "< 5",
};

// ECharts options are deeply nested and loosely typed; the assertions below only read known keys.
type Opt = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe("chart options", () => {
  it("draws series with different line styles and symbols (not colour alone, R-NF-20)", () => {
    const o = timeSeriesOption(TIME_SERIES.series ?? [], ctx) as Opt;
    expect(o.series[0].lineStyle.type).toBe("solid");
    expect(o.series[1].lineStyle.type).toBe("dashed");
    expect(o.series[0].symbol).not.toBe(o.series[1].symbol);
    expect(o.aria.decal.show).toBe(true);
  });

  it("stacks bar series only when asked and hides suppressed values", () => {
    const series = [
      { key: "a", label: "A", points: [{ x: "k", y: 3 }, { x: "j", y: null, suppressed: true }] },
      { key: "b", label: "B", points: [{ x: "k", y: 2 }, { x: "j", y: 4 }] },
    ];
    const stacked = barOption(series, ctx, { stacked: true }) as Opt;
    expect(stacked.series.every((s: Opt) => s.stack === "total")).toBe(true);
    expect(stacked.series[0].data).toEqual([3, null]);
    expect((barOption(series, ctx) as Opt).series[0].stack).toBeUndefined();
  });

  it("donut percentages add up to 100 and zero slices are dropped", () => {
    expect(donutShares([1, 1, 1]).reduce((a, b) => a + b, 0)).toBe(100);
    const o = donutOption([{ key: "x", label: "X", points: [{ x: "a", y: 1 }, { x: "b", y: 2 }, { x: "c", y: 0 }] }], ctx) as Opt;
    expect(o.series[0].data).toHaveLength(2);
  });

  it("gauge keeps the configured scale", () => {
    const o = gaugeOption(40, 0, 200, ctx) as Opt;
    expect(o.series[0]).toMatchObject({ min: 0, max: 200 });
  });
});
