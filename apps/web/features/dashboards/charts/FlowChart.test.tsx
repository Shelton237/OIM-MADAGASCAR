import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithProviders } from "@/test-utils/render";
import { FlowChart } from "./FlowChart";

const points = (ys: number[]) => ys.map((y, i) => ({ x: `2026-03-${String(i + 2).padStart(2, "0")}`, y }));

describe("FlowChart", () => {
  it("names the chart and its series, and labels the axis with day and month", () => {
    renderWithProviders(
      <FlowChart
        label="Flux"
        series={[
          { key: "entries", label: { fr: "Entrées" }, points: points([10, 20, 30]) },
          { key: "exits", label: { fr: "Sorties" }, points: points([5, 6, 7]) },
        ]}
      />,
    );
    expect(screen.getByRole("img", { name: "Flux (Entrées, Sorties)" })).toBeInTheDocument();
    expect(screen.getByText("02/03")).toBeInTheDocument();
  });

  it("does not fail without data", () => {
    renderWithProviders(<FlowChart label="Flux" series={[]} />);
    expect(screen.getByRole("img", { name: /Flux/ })).toBeInTheDocument();
  });
});
