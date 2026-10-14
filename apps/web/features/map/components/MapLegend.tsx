"use client";

import { useId } from "react";
import { useFormatter, useTranslations } from "next-intl";
import type { Classification, ClassificationMethod, GeoMeta } from "../api/types";
import type { Legend } from "../lib/classify";
import { MAX_CLASSES, MIN_CLASSES } from "../lib/classify";
import { symbolPath, type SymbolShape } from "../lib/flowmap";
import { mapVar, rampVar } from "../lib/palette";
import type { ReferenceCircle } from "../lib/symbols";

export interface MapLegendProps {
  legend: Legend | null;
  unit: string;
  indicatorLabel: string;
  references: ReferenceCircle[];
  geoMeta: GeoMeta | null;
  hasAlerts: boolean;
  hasProvisionalDistricts: boolean;
  hasProvisionalSites: boolean;
  /** No fill to explain (points or alerts layer, or a period without data). */
  noData: boolean;
  /** Caption of the strip (for example "Flux d'origine vers Mahajanga"). */
  caption: string;
  /** True when priority units are drawn with a dotted outline. */
  hasPriority: boolean;
  classification: Classification;
  /** Editable only when the server does not impose manual boundaries. */
  onClassification: (value: Classification) => void;
  /** Sample arc widths of the fixed flow scale (empty when no arc is drawn). */
  flowSamples?: { value: number; width: number }[];
  /** Directions drawn on the map (solid arrows for entries, dashed for exits). */
  directions?: ("in" | "out")[];
  /** Shapes of the points of entry present on the map. */
  shapes?: SymbolShape[];
  /** True for a count indicator: units without a record are "no flow" (plain land), not "no data" (hatch). */
  countsZero?: boolean;
}

const SHAPE_KEY: Record<SymbolShape, string> = { triangle: "airport", diamond: "port", square: "bus", circle: "other" };

/**
 * Legend of the map, built from the SAME classes as the fill (lib/classify.ts via prepare.ts): numeric class bounds, flow width
 * scale, point shapes, alert and no-data keys. Every colour has a redundant cue (bounds, shapes, dashes, "!" badge, hatch).
 */
export function MapLegend(props: MapLegendProps) {
  const t = useTranslations("map");
  const f = useFormatter();
  const id = useId();
  const num = (n: number) => f.number(n, { maximumFractionDigits: 2 });
  const { legend } = props;
  const manual = props.classification.method === "manual";
  const samples = props.flowSamples ?? [];
  const directions = props.directions ?? [];

  return (
    <section className="map-legend" aria-label={t("legend.title")}>
      <div className="map-legend-bar">
        <span className="map-legend-caption">{props.caption}</span>
        {!props.noData && legend ? (
          <ol className="map-ramp" aria-label={t("legend.title")} data-classes={legend.classes.length}>
            {legend.classes.map((c) => (
              <li key={c.index} className="map-ramp-item" aria-label={t("legend.class", { index: c.index, from: num(c.from), to: num(c.to) })}>
                <span className="map-swatch" style={{ background: rampVar(c.slot) }} data-slot={c.slot} aria-hidden="true" />
                <span className="map-ramp-bound num" aria-hidden="true">
                  {num(c.from)}
                </span>
              </li>
            ))}
            <li className="map-ramp-end num" aria-hidden="true">
              {num(legend.max)} <span className="map-ramp-unit">{props.unit}</span>
            </li>
          </ol>
        ) : null}
        <span className="map-legend-spacer" />
        <span className="map-legend-note" title={props.geoMeta ? t("legend.boundaries", { source: props.geoMeta.source, vintage: props.geoMeta.vintage }) : undefined}>
          {[props.hasPriority ? t("legend.priority") : null, props.geoMeta?.provisional ? t("legend.indicative") : null].filter(Boolean).join(" · ")}
        </span>
      </div>

      <ul className="map-legend-keys">
        {samples.length > 0 ? (
          <li className="map-key-flows" aria-label={t("legend.flowWidths", { values: samples.map((s) => num(s.value)).join(", "), unit: props.unit })}>
            <svg width={samples.length * 58} height={20} aria-hidden="true">
              {samples.map((s, i) => (
                <g key={s.value}>
                  <line x1={i * 58 + 2} x2={i * 58 + 22} y1={10} y2={10} style={{ stroke: mapVar("flowIn"), strokeWidth: s.width, strokeLinecap: "round", strokeOpacity: 0.85 }} />
                  <text x={i * 58 + 27} y={14} className="map-key-text">
                    {num(s.value)}
                  </text>
                </g>
              ))}
            </svg>
          </li>
        ) : null}
        {directions.includes("in") ? (
          <li>
            <svg width={30} height={14} aria-hidden="true">
              <line x1={2} x2={20} y1={7} y2={7} style={{ stroke: mapVar("flowIn"), strokeWidth: 3, strokeLinecap: "round" }} />
              <path d="M28 7 L19 2.5 L19 11.5 Z" style={{ fill: mapVar("flowIn") }} />
            </svg>
            {t("legend.flowIn")}
          </li>
        ) : null}
        {directions.includes("out") ? (
          <li>
            <svg width={30} height={14} aria-hidden="true">
              <line x1={2} x2={20} y1={7} y2={7} style={{ stroke: mapVar("flowOut"), strokeWidth: 3, strokeDasharray: "5 3" }} />
              <path d="M28 7 L19 2.5 L19 11.5 Z" style={{ fill: mapVar("flowOut") }} />
            </svg>
            {t("legend.flowOut")}
          </li>
        ) : null}
        {(props.shapes ?? []).map((shape) => (
          <li key={shape}>
            <svg width={18} height={18} aria-hidden="true">
              <path d={symbolPath(shape, 9, 9, 6)} style={{ fill: mapVar("poeFill"), stroke: mapVar("poeStroke"), strokeWidth: 1.5 }} />
            </svg>
            {t(`legend.shape.${SHAPE_KEY[shape]}`)}
          </li>
        ))}
        {props.hasAlerts ? (
          <li>
            <span className="map-key-alert" aria-hidden="true">
              !
            </span>
            {t("legend.alert")}
          </li>
        ) : null}
        {props.countsZero && !props.noData ? (
          <li>
            <span className="map-swatch map-swatch-zero" aria-hidden="true" />
            {t("legend.noFlow")}
          </li>
        ) : null}
        <li>
          <span className="map-swatch map-swatch-nodata" aria-hidden="true" />
          {t("legend.noData")}
        </li>
        {props.hasProvisionalDistricts ? (
          <li>
            <span className="map-key-prov-district" aria-hidden="true" />
            {t("legend.provisionalDistricts")}
          </li>
        ) : null}
        {props.hasProvisionalSites ? (
          <li>
            <span className="map-key-prov-site" aria-hidden="true" />
            {t("legend.provisionalSites")}
          </li>
        ) : null}
        {props.references.length > 0 ? (
          <li className="map-key-circles" aria-label={t("legend.circlesValues", { indicator: props.indicatorLabel, values: props.references.map((r) => num(r.value)).join(", ") })}>
            <svg width={props.references.reduce((w, r) => w + r.radius * 2 + 40, 4)} height={Math.max(...props.references.map((r) => r.radius * 2)) + 4} aria-hidden="true">
              {
                props.references.reduce<{ x: number; nodes: React.ReactNode[] }>(
                  (acc, r) => {
                    const h = Math.max(...props.references.map((x) => x.radius * 2)) + 2;
                    const cx = acc.x + r.radius;
                    acc.nodes.push(
                      <g key={r.value}>
                        <circle cx={cx} cy={h - r.radius} r={r.radius} className="map-ref-circle" />
                        <text x={cx + r.radius + 3} y={h - 2} className="map-key-text">
                          {num(r.value)}
                        </text>
                      </g>,
                    );
                    return { x: acc.x + r.radius * 2 + 40, nodes: acc.nodes };
                  },
                  { x: 2, nodes: [] },
                ).nodes
              }
            </svg>
          </li>
        ) : null}
      </ul>

      <details className="map-legend-details">
        <summary>{t("legend.details")}</summary>
        <div className="map-legend-body">
          <p className="map-legend-title">
            <strong>{props.indicatorLabel}</strong> <span className="tiny">{t("legend.unit", { unit: props.unit })}</span>
          </p>
          {props.noData || !legend ? <p className="small">{t("empty")}</p> : null}
          <div className="map-legend-config">
            <div className="ui-field">
              <label className="ui-label" htmlFor={`${id}-method`}>
                {t("legend.method")}
              </label>
              <select
                id={`${id}-method`}
                className="ui-input"
                value={manual ? "quantile" : props.classification.method}
                onChange={(e) => props.onClassification({ ...props.classification, method: e.target.value as ClassificationMethod, breaks: undefined })}
              >
                <option value="quantile">{t("legend.methodQuantile")}</option>
                <option value="equal">{t("legend.methodEqual")}</option>
              </select>
            </div>
            <div className="ui-field">
              <label className="ui-label" htmlFor={`${id}-count`}>
                {t("legend.count")}
              </label>
              <select
                id={`${id}-count`}
                className="ui-input"
                value={Math.min(MAX_CLASSES, props.classification.classes)}
                onChange={(e) =>
                  props.onClassification({ ...props.classification, method: manual ? "quantile" : props.classification.method, classes: Number(e.target.value), breaks: undefined })
                }
              >
                {Array.from({ length: MAX_CLASSES - MIN_CLASSES + 1 }, (_, i) => MIN_CLASSES + i).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="tiny">{t("legend.circles", { indicator: props.indicatorLabel })}</p>
          {props.geoMeta ? (
            <p className="tiny map-legend-source">
              {t("legend.boundaries", { source: props.geoMeta.source, vintage: props.geoMeta.vintage })}
              {props.geoMeta.provisional ? ` ${t("legend.provisionalBoundaries")}` : ""}
            </p>
          ) : null}
        </div>
      </details>
    </section>
  );
}
