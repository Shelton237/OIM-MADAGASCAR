import { newId } from "./format";
import type { GroupBy, WidgetConfig, WidgetLayout, WidgetType } from "../types";

interface WidgetMeta {
  layout: WidgetLayout;
  groupBy?: GroupBy;
  /** Dimensions the builder offers for this type. */
  groups: GroupBy[];
}

/** Library of widget types (R-DB-2) with their defaults. Content (indicator, filters) is always user configuration. */
export const WIDGET_META: Record<WidgetType, WidgetMeta> = {
  keyFigure: { layout: { w: 3, h: 1 }, groupBy: "none", groups: ["none"] },
  timeSeries: { layout: { w: 6, h: 2 }, groupBy: "time", groups: ["time"] },
  bar: { layout: { w: 6, h: 2 }, groupBy: "site", groups: ["site", "adminUnit", "field", "time"] },
  stackedBar: { layout: { w: 6, h: 2 }, groupBy: "time", groups: ["time", "site", "adminUnit", "field"] },
  donut: { layout: { w: 4, h: 2 }, groupBy: "field", groups: ["site", "adminUnit", "field"] },
  gauge: { layout: { w: 3, h: 2 }, groupBy: "none", groups: ["none"] },
  table: { layout: { w: 6, h: 2 }, groupBy: "site", groups: ["site", "adminUnit", "field", "time"] },
  text: { layout: { w: 6, h: 1 }, groups: [] },
  map: { layout: { w: 12, h: 3 }, groups: [] },
};

export function newWidget(type: WidgetType): WidgetConfig {
  const meta = WIDGET_META[type];
  return {
    id: newId("w"),
    type,
    title: "",
    layout: { ...meta.layout },
    groupBy: meta.groupBy,
    step: meta.groupBy === "time" ? "day" : undefined,
    filters: {},
    options: type === "gauge" ? { gaugeMin: 0, gaugeMax: 100 } : {},
  };
}

export const WIDTHS: WidgetLayout["w"][] = [3, 4, 6, 8, 12];

export function resize(widget: WidgetConfig, direction: 1 | -1): WidgetConfig {
  const i = WIDTHS.indexOf(widget.layout.w);
  const next = WIDTHS[Math.min(WIDTHS.length - 1, Math.max(0, i + direction))] as WidgetLayout["w"];
  return { ...widget, layout: { ...widget.layout, w: next } };
}

/** Moves an item by `delta` positions; keyboard and button alternative to drag and drop (WCAG 2.5.7). */
export function move<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  if (target < 0 || target >= list.length) return [...list];
  const copy = [...list];
  const [item] = copy.splice(index, 1);
  copy.splice(target, 0, item as T);
  return copy;
}
