import { BASE_CATEGORY, MISSING_CATEGORY, type AnalyticsMeta, type Enveloped, type Grain, type UnitLevel, type WidgetFilters, type WidgetInput } from "@mdp/shared";
import { queryFacts, valueOf, buildMeta, provisionalShare, type FactRow } from "./facts";
import { sitesById, unitsById } from "./geo";
import { findIndicator, type IndicatorRecord } from "./indicators";
import { mergeFilters, readBreakdown, readChoropleth, readKpi, readSeries, resolveFilters, roundTo, type ReadContext, type ResolvedFilters } from "./read";
import { PRODUCTION_SOURCE } from "./source";
import { todayInZone } from "./periods";

/** Evaluates a widget (R-DB-2) from its configuration: one entry point for dashboards, drill-down and exports. */

export interface GroupedRow {
  key: string;
  label: string;
  value: number | null;
  nRecords: number;
  provisionalShare: number;
  share?: number | null;
}

export type WidgetData =
  | { type: "kpi"; kpi: Awaited<ReturnType<typeof readKpi>>["data"] }
  | { type: "timeseries"; series: Awaited<ReturnType<typeof readSeries>>["data"][] }
  | { type: "bar" | "donut"; groupBy: string; items: GroupedRow[] }
  | { type: "stacked_bar"; periods: string[]; series: { key: string; label: string; points: { t: string; value: number | null }[] }[] }
  | { type: "gauge"; value: number | null; min: number; max: number }
  | { type: "table"; groupBy: string; columns: string[]; rows: GroupedRow[] }
  | { type: "map"; map: Awaited<ReturnType<typeof readChoropleth>>["data"] }
  | { type: "text"; text: WidgetInput["config"]["text"] | null };

export interface WidgetEvaluation {
  widgetId?: string;
  data: WidgetData;
  meta: AnalyticsMeta | null;
}

export interface WidgetContext extends ReadContext {
  countryId: string;
}

const adminLevel = (l: UnitLevel | undefined): "region" | "district" | "commune" => (l === "region" || l === "commune" ? l : "district");

async function grouped(c: WidgetContext, ind: IndicatorRecord, f: ResolvedFilters, groupBy: "unit" | "site" | "period" | "category", level: UnitLevel): Promise<{ rows: GroupedRow[]; meta: AnalyticsMeta }> {
  const src = c.src ?? PRODUCTION_SOURCE;
  if (groupBy === "category") {
    const b = await readBreakdown(c, ind, f);
    return { rows: b.data.items.map((i) => ({ key: i.key, label: i.label, value: i.count, nRecords: i.count ?? 0, provisionalShare: b.meta.provisionalShare, share: i.share })), meta: b.meta };
  }
  const siteLevel = groupBy === "site";
  const res = await queryFacts(c.db, {
    src,
    indicator: ind,
    grain: f.grain,
    from: f.from,
    to: f.to,
    level: siteLevel ? "site" : groupBy === "period" ? "country" : level,
    groupBy: [groupBy],
    states: f.states,
    formKey: f.formKey,
    fields: f.fields,
    unitId: groupBy === "unit" ? null : f.unitId,
    siteIds: f.siteId ? [f.siteId] : null,
  });
  const ids = res.rows.map((r) => (siteLevel ? r.siteId : r.unitId)).filter((x): x is string => Boolean(x));
  const names = siteLevel ? await sitesById(c.db, src, ids) : await unitsById(c.db, src, ids);
  const out: GroupedRow[] = res.rows.map((r: FactRow) => {
    const id = groupBy === "period" ? (r.period as string) : ((siteLevel ? r.siteId : r.unitId) as string);
    return {
      key: id,
      label: groupBy === "period" ? id : (names.get(id)?.name ?? id),
      value: roundTo(valueOf(ind, r), (ind.display?.decimals ?? 0) + 2),
      nRecords: r.nRecords,
      provisionalShare: provisionalShare(r.nRecords, r.nProvisional),
    };
  });
  return { rows: out, meta: buildMeta(ind, res, f) };
}

export async function evaluateWidget(
  c: WidgetContext,
  projectId: string,
  widget: Pick<WidgetInput, "type" | "indicatorId" | "indicatorIds" | "config" | "filters"> & { id?: string },
  globalFilters: WidgetFilters,
): Promise<WidgetEvaluation> {
  const today = c.today ?? todayInZone();
  const filters = mergeFilters(globalFilters, widget.filters);
  const cfg = widget.config;
  const f = resolveFilters(filters, cfg.grain ?? "day", today);
  const base = { widgetId: widget.id };
  if (widget.type === "text") return { ...base, data: { type: "text", text: cfg.text ?? null }, meta: null };

  const loaded = async (id: string): Promise<IndicatorRecord> => {
    const ind = await findIndicator(c.db, id);
    if (!ind || ind.project_id !== projectId || ind.status !== "active") throw Object.assign(new Error("Indicator not found"), { notFound: true });
    return ind;
  };
  const ind = await loaded(widget.indicatorId as string);
  const grain: Grain = f.grain;
  void grain;

  switch (widget.type) {
    case "kpi": {
      const r = await readKpi(c, ind, f, cfg.compareDays);
      return { ...base, data: { type: "kpi", kpi: r.data }, meta: r.meta };
    }
    case "timeseries": {
      const ids = [widget.indicatorId as string, ...widget.indicatorIds.filter((x) => x !== widget.indicatorId)];
      const out: Enveloped<Awaited<ReturnType<typeof readSeries>>["data"]>[] = [];
      for (const id of ids) out.push(await readSeries(c, id === ind.id ? ind : await loaded(id), f));
      const metas = out.map((o) => o.meta);
      const asOfs = metas.map((m) => m.asOf).filter((x): x is string => Boolean(x)).sort();
      const meta = { ...(metas[0] as AnalyticsMeta), asOf: asOfs[0] ?? null };
      return { ...base, data: { type: "timeseries", series: out.map((o) => o.data) }, meta };
    }
    case "bar":
    case "donut":
    case "table": {
      const groupBy = (cfg.groupBy && cfg.groupBy !== "none" ? cfg.groupBy : ind.kind === "breakdown" ? "category" : "unit") as "unit" | "site" | "period" | "category";
      const g = await grouped(c, ind, f, groupBy, adminLevel(cfg.unitLevel));
      let items = g.rows;
      if (widget.type !== "table" || cfg.order) {
        const order = cfg.order ?? (groupBy === "period" ? "label" : "value_desc");
        items = [...items].sort((a, b) => (order === "label" ? a.label.localeCompare(b.label) : order === "value_asc" ? (a.value ?? 0) - (b.value ?? 0) : (b.value ?? 0) - (a.value ?? 0)));
      }
      if (cfg.limit) items = items.slice(0, cfg.limit);
      if (widget.type === "table") return { ...base, data: { type: "table", groupBy, columns: ["label", "value", "nRecords", "provisionalShare"], rows: items }, meta: g.meta };
      return { ...base, data: { type: widget.type, groupBy, items }, meta: g.meta };
    }
    case "stacked_bar": {
      const src = c.src ?? PRODUCTION_SOURCE;
      const res = await queryFacts(c.db, { src, indicator: ind, grain: f.grain, from: f.from, to: f.to, level: "country", groupBy: ind.kind === "breakdown" ? ["period", "category"] : ["period"], states: f.states, formKey: f.formKey, fields: f.fields });
      const periods = [...new Set(res.rows.map((r) => r.period as string))].sort();
      const keys = [...new Set(res.rows.map((r) => r.category ?? "total"))].filter((k) => k !== BASE_CATEGORY && k !== MISSING_CATEGORY);
      const series = keys.map((k) => ({
        key: k,
        label: k,
        points: periods.map((t) => {
          const r = res.rows.find((x) => x.period === t && (x.category ?? "total") === k);
          return { t, value: r ? roundTo(valueOf(ind, r), (ind.display?.decimals ?? 0) + 2) : 0 };
        }),
      }));
      return { ...base, data: { type: "stacked_bar", periods, series }, meta: buildMeta(ind, res, f) };
    }
    case "gauge": {
      const r = await readKpi(c, ind, f, undefined);
      return { ...base, data: { type: "gauge", value: r.data.value, min: cfg.gauge?.min ?? 0, max: cfg.gauge?.max ?? 100 }, meta: r.meta };
    }
    case "map": {
      const r = await readChoropleth(c, ind, f, { level: adminLevel(cfg.unitLevel), countryId: c.countryId });
      return { ...base, data: { type: "map", map: r.data }, meta: r.meta };
    }
  }
}
