"use client";

import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import { BarChart, GaugeChart, LineChart, PieChart } from "echarts/charts";
import { AriaComponent, GridComponent, LegendComponent, MarkLineComponent, MarkPointComponent, TooltipComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { EChartsCoreOption } from "echarts/core";

// Tree-shaken ECharts (Apache 2.0). SVG rendering keeps text crisp, prints well and exposes real DOM nodes.
echarts.use([LineChart, BarChart, PieChart, GaugeChart, GridComponent, TooltipComponent, LegendComponent, AriaComponent, MarkLineComponent, MarkPointComponent, SVGRenderer]);

export interface EChartProps {
  option: EChartsCoreOption;
  /** Short description for assistive technology; the full alternative is the data table of the widget. */
  label: string;
  height?: number;
}

/** Thin wrapper: creates the instance, resizes with its container and disposes on unmount. */
export function EChart({ option, label, height = 260 }: EChartProps) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const instance = echarts.init(node, undefined, { renderer: "svg" });
    chart.current = instance;
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => instance.resize()) : null;
    observer?.observe(node);
    return () => {
      observer?.disconnect();
      instance.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    chart.current?.setOption(option, { notMerge: true });
  }, [option]);

  return <div ref={ref} role="img" aria-label={label} className="dsb-chart" style={{ height }} />;
}

export default EChart;
