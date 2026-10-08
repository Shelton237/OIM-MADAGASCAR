"use client";

import { useId } from "react";
import { useFormatter, useTranslations } from "next-intl";
import type { Classification, ClassificationMethod, GeoMeta } from "../api/types";
import type { Legend } from "../lib/classify";
import { MAX_CLASSES, MIN_CLASSES } from "../lib/classify";
import { colorForSlot, textColorOn, type MapTheme } from "../lib/palette";
import { MOCK_RAMP } from "../lib/flowmap";
import type { ReferenceCircle } from "../lib/symbols";

export interface MapLegendProps {
  theme: MapTheme;
  legend: Legend | null;
  unit: string;
  indicatorLabel: string;
  references: ReferenceCircle[];
  geoMeta: GeoMeta | null;
  hasAlerts: boolean;
  hasProvisionalDistricts: boolean;
  hasProvisionalSites: boolean;
  noData: boolean;
  /** Caption of the strip (for example "Flux d'origine vers Mahajanga"). */
  caption: string;
  /** True when priority units are drawn with a dotted outline. */
  hasPriority: boolean;
  classification: Classification;
  /** Editable only when the server does not impose manual boundaries. */
  onClassification: (value: Classification) => void;
}

/** Numbered, chiffred legend: bounds are printed, class numbers sit inside the swatches (greyscale-safe, R-NF-20). */
export function MapLegend(props: MapLegendProps) {
  const t = useTranslations("map");
  const f = useFormatter();
  const id = useId();
  const num = (n: number) => f.number(n, { maximumFractionDigits: 2 });
  const { legend } = props;
  const manual = props.classification.method === "manual";

  return (
    <section className="map-legend" aria-label={t("legend.title")}>
      <div className="map-legend-bar">
        <span className="map-legend-caption">{props.caption}</span>
        {!props.noData && legend ? (
          <>
            <span
              className="map-strip"
              role="img"
              aria-label={t("legend.stripAria", { from: num(legend.min), to: num(legend.max), unit: props.unit })}
            >
              {MOCK_RAMP[props.theme].map((color) => (
                <i key={color} style={{ background: color }} />
              ))}
            </span>
            <span className="map-strip-end" aria-hidden="true">
              {t("legend.low")}
            </span>
            <span className="map-strip-end" aria-hidden="true">
              {t("legend.high")}
            </span>
          </>
        ) : null}
        <span className="map-legend-spacer" />
        <span className="map-legend-note" title={props.geoMeta ? t("legend.boundaries", { source: props.geoMeta.source, vintage: props.geoMeta.vintage }) : undefined}>
          {[props.hasPriority ? t("legend.priority") : null, props.geoMeta?.provisional ? t("legend.indicative") : null].filter(Boolean).join(" · ")}
        </span>
      </div>
      <details className="map-legend-details">
        <summary>{t("legend.details")}</summary>
      <div className="map-legend-body">
      <div className="map-legend-main">
        <p className="map-legend-title">
          <strong>{props.indicatorLabel}</strong> <span className="tiny">{t("legend.unit", { unit: props.unit })}</span>
        </p>
        {props.noData || !legend ? (
          <p className="small">{t("empty")}</p>
        ) : (
          <ol className="map-ramp" aria-label={t("legend.title")}>
            {legend.classes.map((c) => {
              const bg = colorForSlot(props.theme, c.slot);
              return (
                <li key={c.index} className="map-ramp-item" aria-label={t("legend.class", { index: c.index, from: num(c.from), to: num(c.to) })}>
                  <span className="map-swatch" style={{ background: bg, color: textColorOn(bg, "#00105B", "#FFFFFF") }} aria-hidden="true">
                    {c.index}
                  </span>
                  <span className="map-ramp-bound num" aria-hidden="true">
                    {num(c.from)}
                  </span>
                </li>
              );
            })}
            <li className="map-ramp-end num" aria-hidden="true">
              {num(legend.max)}
            </li>
          </ol>
        )}
        <ul className="map-legend-keys">
          <li>
            <span className="map-swatch map-swatch-nodata" aria-hidden="true" />
            {t("legend.noData")}
          </li>
          {props.hasAlerts ? (
            <li>
              <span className="map-key-alert" aria-hidden="true">
                !
              </span>
              {t("legend.alert")}
            </li>
          ) : null}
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
        </ul>
        {props.references.length > 0 ? (
          <div className="map-circles" aria-label={t("legend.circles", { indicator: props.indicatorLabel })}>
            <svg width={props.references.reduce((w, r) => w + r.radius * 2 + 44, 4)} height={58} aria-hidden="true">
              {props.references.reduce<{ x: number; nodes: React.ReactNode[] }>(
                (acc, r) => {
                  const cx = acc.x + r.radius;
                  acc.nodes.push(
                    <g key={r.value}>
                      <circle cx={cx} cy={54 - r.radius} r={r.radius} className="map-ref-circle" />
                      <text x={cx + r.radius + 4} y={50} className="map-ref-text">
                        {num(r.value)}
                      </text>
                    </g>,
                  );
                  return { x: acc.x + r.radius * 2 + 44, nodes: acc.nodes };
                },
                { x: 2, nodes: [] },
              ).nodes}
            </svg>
            <p className="tiny">{t("legend.circles", { indicator: props.indicatorLabel })}</p>
          </div>
        ) : null}
      </div>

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
            value={props.classification.classes}
            onChange={(e) => props.onClassification({ ...props.classification, method: manual ? "quantile" : props.classification.method, classes: Number(e.target.value) })}
          >
            {Array.from({ length: MAX_CLASSES - MIN_CLASSES + 1 }, (_, i) => MIN_CLASSES + i).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
      </div>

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
