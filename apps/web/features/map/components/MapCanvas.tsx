"use client";

import type * as GeoJSON from "geojson";
import "maplibre-gl/dist/maplibre-gl.css";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MlMap, Marker, StyleSpecification } from "maplibre-gl";
import { Protocol } from "pmtiles";
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { GeoSourceSpec, Selection, UnitInfo } from "../api/types";
import { createHatchImage, createRingImage } from "../lib/images";
import { actionForKey, type MapKeyAction } from "../lib/keynav";
import { mergeBbox } from "../lib/geo";
import type { MapTheme } from "../lib/palette";
import type { UnitState } from "../lib/prepare";
import { buildMapStyle, clusterRadiusExpression, INTERACTIVE_SITE_LAYERS, LAYER, SRC_ADMIN, SRC_SITES } from "../lib/style";

export interface MapCanvasHandle {
  zoomIn(): void;
  zoomOut(): void;
  resetView(): void;
  /** Light-theme snapshot of the current view (the theme is switched temporarily when needed). */
  capture(): Promise<HTMLCanvasElement | null>;
}

export interface AlertBadge {
  id: string;
  kind: "unit" | "site";
  lon: number;
  lat: number;
  count: number;
  critical: boolean;
  label: string;
}

export interface MapCanvasProps {
  theme: MapTheme;
  source: GeoSourceSpec;
  basemapUrl?: string;
  /** Land silhouette drawn under and over the units (sea, land and coast of the capture). */
  land?: GeoJSON.FeatureCollection | null;
  /** Administrative level shown (a dotted outline marks priority regions at region level). */
  level?: string;
  /** Names of units are printed on the map when true (priority units and units with a value). */
  unitLabels?: boolean;
  /** Label of a group of sites that overlap at the current zoom (for example "Mahajanga · 4 points"); single sites show their name. */
  clusterLabel?: (count: number) => string;
  /** Flow values per unit for the flow-map renderer (arcs towards the hub and fill). Ignored by the MapLibre canvas. */
  flows?: {
    mode: "origin" | "destination" | "points";
    values: Record<string, number>;
    /** Flow from or to other countries, drawn from the top left corner of the map. */
    abroad?: number;
    abroadLabel?: string;
    abroadAt?: [number, number];
    /** Largest total of the hub over the timeline (scale of its circle). */
    hubScale?: number;
  };
  units: readonly UnitInfo[];
  states: Readonly<Record<string, UnitState>>;
  sites: GeoJSON.FeatureCollection<GeoJSON.Point>;
  maxSiteValue: number;
  selection: Selection;
  focusCode: string | null;
  badges: readonly AlertBadge[];
  /** Hover text, same content as the side panel (never more). */
  tooltipFor: (target: { kind: "unit" | "site"; id: string }) => string | null;
  onSelect: (selection: Selection) => void;
  onBadge: (badge: AlertBadge) => void;
  onAction: (action: MapKeyAction) => void;
  onError?: () => void;
  ariaLabel: string;
  helpId: string;
  handleRef: MutableRefObject<MapCanvasHandle | null>;
}

let protocolRegistered = false;
function registerPmtiles(): void {
  if (protocolRegistered) return;
  const protocol = new Protocol();
  maplibregl.addProtocol("pmtiles", protocol.tile as unknown as Parameters<typeof maplibregl.addProtocol>[1]);
  protocolRegistered = true;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

export default function MapCanvas(props: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const styleReady = useRef(false);
  const markers = useRef<Marker[]>([]);
  const labelMarkers = useRef<Marker[]>([]);
  const siteLabelMarkers = useRef<Marker[]>([]);
  const siteSignature = useRef("");
  const appliedSelection = useRef<{ unit?: string; site?: string; focus?: string }>({});
  const [tooltip, setTooltip] = useState<{ x: number; y: number; text: string } | null>(null);

  const bounds = (): [number, number, number, number] | null => mergeBbox(propsRef.current.units.map((u) => u.bbox));
  const sourceLayer = (): string | undefined => {
    const s = propsRef.current.source;
    return s.kind === "vector" ? s.sourceLayer : undefined;
  };
  const makeStyle = (theme: MapTheme): StyleSpecification =>
    buildMapStyle({
      theme,
      boundaries: propsRef.current.source,
      basemapUrl: propsRef.current.basemapUrl,
      land: propsRef.current.land,
      provisionalOutline: propsRef.current.level !== "region",
      sites: propsRef.current.sites,
      maxSiteValue: propsRef.current.maxSiteValue,
    });

  /** Pushes data (feature states, circles, selection) to the map. Called after each style load and each data change. */
  const sync = () => {
    const map = mapRef.current;
    const p = propsRef.current;
    if (!map || !styleReady.current) return;
    const layer = sourceLayer();
    for (const [code, s] of Object.entries(p.states)) {
      map.setFeatureState({ source: SRC_ADMIN, id: code, ...(layer ? { sourceLayer: layer } : {}) }, { slot: s.slot, alert: s.alert, provisional: s.provisional });
    }
    (map.getSource(SRC_SITES) as GeoJSONSource | undefined)?.setData(p.sites);
    if (map.getLayer(LAYER.clusters)) map.setPaintProperty(LAYER.clusters, "circle-radius", clusterRadiusExpression(p.maxSiteValue));
    applySelection();
  };

  const applySelection = () => {
    const map = mapRef.current;
    const p = propsRef.current;
    if (!map || !styleReady.current) return;
    const layer = sourceLayer();
    const admin = (id: string) => ({ source: SRC_ADMIN, id, ...(layer ? { sourceLayer: layer } : {}) });
    const prev = appliedSelection.current;
    if (prev.unit) map.setFeatureState(admin(prev.unit), { selected: false });
    if (prev.focus) map.setFeatureState(admin(prev.focus), { focus: false });
    if (prev.site) map.setFeatureState({ source: SRC_SITES, id: prev.site }, { selected: false });
    const next: typeof prev = {};
    if (p.selection?.kind === "unit") next.unit = p.selection.code;
    if (p.selection?.kind === "site") next.site = p.selection.id;
    if (p.focusCode) next.focus = p.focusCode;
    if (next.unit) map.setFeatureState(admin(next.unit), { selected: true });
    if (next.focus) map.setFeatureState(admin(next.focus), { focus: true });
    if (next.site) map.setFeatureState({ source: SRC_SITES, id: next.site }, { selected: true });
    appliedSelection.current = next;
  };

  const labelElement = (text: string, className: string): HTMLElement => {
    const el = document.createElement("span");
    el.className = className;
    el.textContent = text;
    el.setAttribute("aria-hidden", "true");
    return el;
  };

  /** Names of the units (decorative: the same information is in the table and the side panel). */
  const refreshUnitLabels = () => {
    const map = mapRef.current;
    if (!map) return;
    labelMarkers.current.forEach((m) => m.remove());
    labelMarkers.current = [];
    const p = propsRef.current;
    if (!p.unitLabels) return;
    for (const unit of p.units) {
      const slot = p.states[unit.code]?.slot ?? 0;
      if (!unit.priority && slot === 0) continue;
      labelMarkers.current.push(new maplibregl.Marker({ element: labelElement(unit.name, `map-label${unit.priority ? "" : " map-label-soft"}`), anchor: "center" }).setLngLat(unit.centroid).addTo(map));
    }
  };

  /** Label of overlapping sites (cluster) or of each site once they separate. */
  const refreshSiteLabels = () => {
    const map = mapRef.current;
    const p = propsRef.current;
    if (!map || !styleReady.current || !map.getLayer(LAYER.sites)) return;
    const found: { key: string; lngLat: [number, number]; text: string }[] = [];
    for (const ft of map.queryRenderedFeatures({ layers: [LAYER.clusters, LAYER.sites] })) {
      const pr = ft.properties ?? {};
      const [lon, lat] = (ft.geometry as GeoJSON.Point).coordinates as [number, number];
      if (pr.cluster) found.push({ key: `c${pr.cluster_id}`, lngLat: [lon, lat], text: p.clusterLabel ? p.clusterLabel(Number(pr.point_count)) : "" });
      else found.push({ key: `s${pr.siteId}`, lngLat: [lon, lat], text: String(pr.name ?? "") });
    }
    const unique = [...new Map(found.map((x) => [x.key, x])).values()].filter((x) => x.text);
    const signature = unique.map((x) => `${x.key}:${x.text}:${x.lngLat.join(",")}`).sort().join("|");
    if (signature === siteSignature.current) return;
    siteSignature.current = signature;
    siteLabelMarkers.current.forEach((m) => m.remove());
    siteLabelMarkers.current = unique.map((x) => new maplibregl.Marker({ element: labelElement(x.text, "map-label map-label-site"), anchor: "bottom-right", offset: [-6, -8] }).setLngLat(x.lngLat).addTo(map));
  };

  // Map creation (once).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (props.source.kind === "vector" || props.basemapUrl) registerPmtiles();
    const b = bounds();
    const map = new maplibregl.Map({
      container: el,
      style: makeStyle(props.theme),
      bounds: b ?? undefined,
      fitBoundsOptions: { padding: 24 },
      center: b ? undefined : [46.7, -19.4],
      zoom: b ? undefined : 4,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      keyboard: false, // keyboard model handled below so that one tab stop drives pan, zoom and unit focus
      canvasContextAttributes: { preserveDrawingBuffer: true },
    });
    map.touchZoomRotate.disableRotation();
    mapRef.current = map;

    map.on("styleimagemissing", (e) => {
      const theme = e.id.endsWith("-dark") ? "dark" : "light";
      const image = e.id.startsWith("hatch") ? createHatchImage(theme) : e.id.startsWith("ring") ? createRingImage(theme) : null;
      if (image && !map.hasImage(e.id)) map.addImage(e.id, image, { pixelRatio: 1 });
    });
    map.on("style.load", () => {
      styleReady.current = true;
      sync();
    });
    map.on("error", () => propsRef.current.onError?.());
    map.on("idle", () => refreshSiteLabels());

    const pick = (point: maplibregl.Point) => {
      const siteFeatures = map.queryRenderedFeatures(point, { layers: [...INTERACTIVE_SITE_LAYERS] });
      const site = siteFeatures[0];
      if (site) return { kind: "site" as const, feature: site };
      const unit = map.queryRenderedFeatures(point, { layers: [LAYER.fill] })[0];
      return unit ? { kind: "unit" as const, feature: unit } : null;
    };

    map.on("click", (e) => {
      const hit = pick(e.point);
      if (!hit) return propsRef.current.onSelect(null);
      const props2 = hit.feature.properties ?? {};
      if (hit.kind === "site") {
        if (props2.cluster) {
          map.easeTo({ center: e.lngLat, zoom: map.getZoom() + 2, duration: prefersReducedMotion() ? 0 : 400 });
          return;
        }
        return propsRef.current.onSelect({ kind: "site", id: String(props2.siteId) });
      }
      propsRef.current.onSelect({ kind: "unit", code: String(props2.code) });
    });
    map.on("mousemove", (e) => {
      const hit = pick(e.point);
      map.getCanvas().style.cursor = hit ? "pointer" : "";
      if (!hit || hit.feature.properties?.cluster) return setTooltip(null);
      const p2 = hit.feature.properties ?? {};
      const text = propsRef.current.tooltipFor(hit.kind === "site" ? { kind: "site", id: String(p2.siteId) } : { kind: "unit", id: String(p2.code) });
      setTooltip(text ? { x: e.point.x, y: e.point.y, text } : null);
    });
    map.on("mouseout", () => setTooltip(null));

    const observer = new ResizeObserver(() => map.resize());
    observer.observe(el);

    props.handleRef.current = {
      zoomIn: () => map.zoomIn({ duration: prefersReducedMotion() ? 0 : 250 }),
      zoomOut: () => map.zoomOut({ duration: prefersReducedMotion() ? 0 : 250 }),
      resetView: () => {
        const box = bounds();
        if (box) map.fitBounds(box, { padding: 24, duration: prefersReducedMotion() ? 0 : 500 });
        else map.easeTo({ center: [46.7, -19.4], zoom: 4 });
      },
      capture: async () => {
        const wasDark = propsRef.current.theme === "dark";
        const settle = () =>
          new Promise<void>((resolve) => {
            map.once("idle", () => resolve());
            map.triggerRepaint();
          });
        if (wasDark) {
          styleReady.current = false;
          map.setStyle(makeStyle("light"), { diff: false });
        }
        await settle();
        const canvas = map.getCanvas();
        const copy = document.createElement("canvas");
        copy.width = canvas.width;
        copy.height = canvas.height;
        copy.getContext("2d")?.drawImage(canvas, 0, 0);
        Object.defineProperty(copy, "clientWidth", { value: canvas.clientWidth });
        if (wasDark) {
          styleReady.current = false;
          map.setStyle(makeStyle("dark"), { diff: false });
        }
        return copy;
      },
    };

    return () => {
      observer.disconnect();
      markers.current.forEach((m) => m.remove());
      markers.current = [];
      labelMarkers.current.forEach((m) => m.remove());
      siteLabelMarkers.current.forEach((m) => m.remove());
      props.handleRef.current = null;
      map.remove();
      mapRef.current = null;
      styleReady.current = false;
    };
  }, []);

  // Theme, boundary source or basemap changed: new style, data re-pushed on style.load.
  const firstStyle = useRef(true);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (firstStyle.current) {
      firstStyle.current = false;
      return;
    }
    styleReady.current = false;
    appliedSelection.current = {};
    map.setStyle(makeStyle(props.theme), { diff: false });
  }, [props.theme, props.source, props.basemapUrl, props.land, props.level]);

  // Data or selection changed.
  useEffect(sync, [props.states, props.sites, props.maxSiteValue]);
  useEffect(refreshUnitLabels, [props.units, props.states, props.unitLabels]);
  useEffect(() => {
    siteSignature.current = "";
    refreshSiteLabels();
  }, [props.sites, props.clusterLabel]);
  useEffect(() => {
    applySelection();
    const map = mapRef.current;
    const sel = props.selection;
    if (!map || !sel) return;
    const duration = prefersReducedMotion() ? 0 : 600;
    if (sel.kind === "unit") {
      const unit = props.units.find((u) => u.code === sel.code);
      if (unit) map.fitBounds(unit.bbox, { padding: 80, maxZoom: 9, duration });
    } else {
      const feature = props.sites.features.find((f) => f.properties?.siteId === sel.id);
      if (feature) map.easeTo({ center: feature.geometry.coordinates as [number, number], zoom: Math.max(map.getZoom(), 8), duration });
    }
  }, [props.selection, props.focusCode]);

  // Alert badges: focusable buttons anchored at the centroid (R-MP-4); the colour is never the only cue.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    markers.current.forEach((m) => m.remove());
    markers.current = props.badges.map((badge) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `map-badge${badge.critical ? " map-badge-critical" : ""}`;
      button.textContent = `! ${badge.count}`;
      button.setAttribute("aria-label", badge.label);
      button.addEventListener("click", (ev) => {
        ev.stopPropagation();
        propsRef.current.onBadge(badge);
      });
      return new maplibregl.Marker({ element: button, anchor: "bottom" }).setLngLat([badge.lon, badge.lat]).addTo(map);
    });
  }, [props.badges]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return; // keys on badges and other inner controls keep their native behaviour
    const action = actionForKey(e.key);
    const map = mapRef.current;
    if (!action || !map) return;
    e.preventDefault();
    if (action.type === "pan") map.panBy([action.dx, action.dy], { duration: prefersReducedMotion() ? 0 : 150 });
    else if (action.type === "zoom") (action.delta > 0 ? map.zoomIn : map.zoomOut).call(map, { duration: prefersReducedMotion() ? 0 : 150 });
    else props.onAction(action);
  };

  return (
    <div className="map-canvas-wrap">
      <div
        ref={containerRef}
        className="map-canvas"
        role="group"
        tabIndex={0}
        aria-label={props.ariaLabel}
        aria-describedby={props.helpId}
        onKeyDown={onKeyDown}
      />
      {tooltip ? (
        <div className="map-tooltip" style={{ left: tooltip.x + 12, top: tooltip.y + 12 }} role="presentation">
          {tooltip.text}
        </div>
      ) : null}
    </div>
  );
}
