"use client";

import type * as GeoJSON from "geojson";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { actionForKey } from "../lib/keynav";
import {
  H,
  HOME_VIEW,
  W,
  arcGeometry,
  arrowHead,
  clampView,
  clusterPoints,
  fitBox,
  flowOpacity,
  flowWidth,
  lerpView,
  particleSeconds,
  project,
  ringContains,
  ringPath,
  shapeOf,
  symbolPath,
  viewBox,
  zoomAround,
  type Pt,
  type View,
} from "../lib/flowmap";
import { LIGHT_TOKEN_VALUES, inlineCssVars, mapVar, rampVar } from "../lib/palette";
import { MAX_RADIUS, MIN_RADIUS } from "../lib/symbols";
import type { MapCanvasHandle, MapCanvasProps } from "./MapCanvas";
import { MapTooltip, type MapCard } from "./MapTooltip";

type Ring = number[][];

function outerRings(g: GeoJSON.Geometry | null): Ring[] {
  if (!g) return [];
  if (g.type === "Polygon") return [g.coordinates[0] as Ring];
  if (g.type === "MultiPolygon") return g.coordinates.map((p) => p[0] as Ring);
  return [];
}

interface SiteNode {
  id: string;
  name: string;
  x: number;
  y: number;
  lon: number;
  lat: number;
  value: number;
  r: number;
  symbol: string;
  alert: number;
}

interface Cluster {
  id: string;
  sites: SiteNode[];
  x: number;
  y: number;
  value: number;
  alert: number;
}

interface Arc {
  id: string;
  direction: "in" | "out";
  unitCode: string | null;
  value: number;
  previous: number | null;
  from: Pt;
  to: Pt;
  trimStart: number;
  trimEnd: number;
  label: string;
}

/** Cluster radius (px): area proportional to the summed value, on the scale of the single symbols, bounded. */
const clusterRadius = (value: number, max: number) => Math.min(MAX_RADIUS * 1.7, Math.max(MIN_RADIUS + 2, MAX_RADIUS * Math.sqrt(value / Math.max(1, max))));
/** Distance (px) under which symbols merge into one hub symbol. */
const CLUSTER_PX = 22;
const ANIMATION_MS = 380;
const DRAG_PX = 4;

/**
 * Flow map drawn in SVG (default renderer). Regions filled with the token ramp (`--map-ramp-1..5`), curved origin-destination
 * arcs with arrowheads and a fixed width scale, points of entry by shape, alerts as halo and thick outline, neighbouring land
 * and main cities as context. Gestures: wheel zoom anchored at the cursor, drag pan, double-click zoom, pinch on touch; the
 * keyboard model of keynav.ts drives the same view (one tab stop), and the table offers everything without a pointer.
 */
export default function SvgMapCanvas(props: MapCanvasProps) {
  const { units, sites, selection, focusCode, badges, flowLayer, reducedMotion = false } = props;
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const boxRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [view, setView] = useState<View>(HOME_VIEW);
  const viewRef = useRef(view);
  viewRef.current = view;
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<{ kind: "unit" | "arc" | "site"; id: string } | null>(null);
  const [tip, setTip] = useState<{ x: number; y: number; card: MapCard } | null>(null);
  const animation = useRef(0);
  const reducedRef = useRef(reducedMotion);
  reducedRef.current = reducedMotion;
  const propsRef = useRef(props);
  propsRef.current = props;

  // ------------------------------------------------------------------ geometry
  const features = useMemo(() => (props.source.kind === "geojson" ? props.source.data.features : []), [props.source]);
  const cells = useMemo(
    () =>
      features
        .map((f) => {
          const code = String(f.properties?.code ?? "");
          const rings = outerRings(f.geometry);
          return { code, rings, d: rings.map((r) => ringPath(r)).join("") };
        })
        .filter((c) => c.code && c.d),
    [features],
  );
  const landD = useMemo(() => (props.land?.features ?? []).flatMap((f) => outerRings(f.geometry)).map((r) => ringPath(r)).join(""), [props.land]);
  const contextLand = useMemo(
    () =>
      (props.context?.features ?? [])
        .filter((f) => f.properties?.kind !== "city")
        .flatMap((f) => outerRings(f.geometry))
        .map((r) => ringPath(r))
        .join(""),
    [props.context],
  );
  const cities = useMemo(
    () =>
      (props.context?.features ?? [])
        .filter((f): f is GeoJSON.Feature<GeoJSON.Point> => f.properties?.kind === "city" && f.geometry?.type === "Point")
        .map((f) => ({ name: String(f.properties?.name ?? ""), p: project(f.geometry.coordinates as [number, number]) }))
        .filter((c) => c.name),
    [props.context],
  );
  const unitByCode = useMemo(() => new Map(units.map((u) => [u.code, u])), [units]);
  const anchorOf = useCallback(
    (code: string): Pt | null => {
      const u = unitByCode.get(code);
      return u ? project(u.anchor ?? u.centroid) : null;
    },
    [unitByCode],
  );

  // View units per CSS pixel: symbols, labels and arrowheads keep their size on screen whatever the zoom.
  const vb = viewBox(view);
  // Before layout (or in tests) one CSS pixel is taken as one view unit at the home zoom.
  const fit = size.w > 0 && size.h > 0 ? Math.min(size.w / vb.w, size.h / vb.h) : size.w > 0 ? size.w / vb.w : view.scale;
  const px = 1 / fit;

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setSize((s) => (s.w === r.width && s.h === r.height ? s : { w: r.width, h: r.height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // ------------------------------------------------------------------- sites and hubs
  const siteNodes = useMemo<SiteNode[]>(
    () =>
      sites.features.map((f) => {
        const [lon, lat] = f.geometry.coordinates as [number, number];
        const p = project([lon, lat]);
        return {
          id: String(f.properties?.siteId),
          name: String(f.properties?.name ?? ""),
          x: p.x,
          y: p.y,
          lon,
          lat,
          value: Number(f.properties?.value ?? 0),
          r: Number(f.properties?.r ?? MIN_RADIUS),
          symbol: String(f.properties?.symbol ?? "circle"),
          alert: Number(f.properties?.alert ?? 0),
        };
      }),
    [sites],
  );
  const clusters = useMemo<Cluster[]>(() => {
    const groups = clusterPoints(siteNodes, CLUSTER_PX * px);
    return groups.map((g) => {
      const value = g.reduce((s, n) => s + n.value, 0);
      return {
        id: g.map((n) => n.id).sort().join("+"),
        sites: g,
        x: g.reduce((s, n) => s + n.x, 0) / g.length,
        y: g.reduce((s, n) => s + n.y, 0) / g.length,
        value,
        alert: Math.max(0, ...g.map((n) => n.alert)),
      };
    });
  }, [siteNodes, px]);
  const clusterOfSite = useMemo(() => {
    const m = new Map<string, Cluster>();
    for (const c of clusters) for (const s of c.sites) m.set(s.id, c);
    return m;
  }, [clusters]);
  const radiusOf = (c: Cluster) => (c.sites.length === 1 ? (c.sites[0] as SiteNode).r : clusterRadius(c.value, props.maxSiteValue));
  const nameOf = (c: Cluster) => (c.sites.length === 1 ? (c.sites[0] as SiteNode).name : (props.hubName ?? c.sites.map((s) => s.name).join(", ")));
  // Unit holding the largest hub (its own arcs would have no length).
  const hubUnits = useMemo(() => {
    const set = new Set<string>();
    for (const c of clusters) {
      const lonLat = [c.sites.reduce((s, n) => s + n.lon, 0) / c.sites.length, c.sites.reduce((s, n) => s + n.lat, 0) / c.sites.length] as [number, number];
      const cell = cells.find((cl) => cl.rings.some((r) => ringContains(r, lonLat)));
      if (cell) set.add(`${cell.code}|${c.id}`);
    }
    return set;
  }, [clusters, cells]);

  // ---------------------------------------------------------------------- arcs
  const abroadAt = useCallback(
    (key: string): Pt => {
      const a = flowLayer?.abroad.find((x) => x.key === key);
      // Without a configured anchor, arcs from other countries start from the top-left corner of the country frame.
      return a?.anchor ? project(a.anchor) : { x: W * 0.06, y: H * 0.04 };
    },
    [flowLayer],
  );
  const arcs = useMemo<Arc[]>(() => {
    if (!flowLayer) return [];
    const grouped = new Map<string, { direction: "in" | "out"; unitCode: string | null; abroadKey: string | null; cluster: Cluster; value: number; previous: number | null }>();
    for (const d of flowLayer.data) {
      const cluster = d.siteId ? clusterOfSite.get(d.siteId) : clusters.length ? [...clusters].sort((a, b) => b.value - a.value)[0] : undefined;
      if (!cluster) continue;
      const end = d.unitCode ?? `abroad:${d.abroadKey}`;
      const key = `${d.direction}|${end}|${cluster.id}`;
      const g = grouped.get(key) ?? { direction: d.direction, unitCode: d.unitCode, abroadKey: d.abroadKey, cluster, value: 0, previous: 0 };
      g.value += d.value;
      g.previous = g.previous === null || d.previous === null ? null : g.previous + d.previous;
      grouped.set(key, g);
    }
    const out: Arc[] = [];
    for (const [key, g] of grouped) {
      const place = g.unitCode ? anchorOf(g.unitCode) : g.abroadKey ? abroadAt(g.abroadKey) : null;
      if (!place) continue;
      if (g.unitCode && hubUnits.has(`${g.unitCode}|${g.cluster.id}`)) continue;
      const hub = { x: g.cluster.x, y: g.cluster.y };
      if (Math.hypot(hub.x - place.x, hub.y - place.y) < 10 * px) continue;
      const placeName = g.unitCode ? (unitByCode.get(g.unitCode)?.name ?? g.unitCode) : (flowLayer.abroad.find((a) => a.key === g.abroadKey)?.label ?? String(g.abroadKey));
      const hubName = nameOf(g.cluster);
      const inbound = g.direction === "in";
      const r = (radiusOf(g.cluster) + 3) * px;
      out.push({
        id: key,
        direction: g.direction,
        unitCode: g.unitCode,
        value: g.value,
        previous: g.previous,
        from: inbound ? place : hub,
        to: inbound ? hub : place,
        trimStart: inbound ? 0 : r,
        trimEnd: inbound ? r : 4 * px,
        label: flowLayer.describe({ direction: g.direction, fromName: inbound ? placeName : hubName, toName: inbound ? hubName : placeName, value: g.value, previous: g.previous }),
      });
    }
    // Largest first, so that small flows stay visible on top.
    return out.sort((a, b) => b.value - a.value);
  }, [flowLayer, clusters, clusterOfSite, anchorOf, abroadAt, hubUnits, unitByCode, px, props.maxSiteValue, props.hubName]);

  const touching = useMemo(() => {
    if (!hover) return null;
    if (hover.kind === "arc") return new Set([hover.id]);
    if (hover.kind === "unit") return new Set(arcs.filter((a) => a.unitCode === hover.id).map((a) => a.id));
    const cluster = clusters.find((c) => c.id === hover.id);
    return cluster ? new Set(arcs.filter((a) => a.id.endsWith(`|${cluster.id}`)).map((a) => a.id)) : null;
  }, [hover, arcs, clusters]);

  // ---------------------------------------------------------------------- view changes
  const animateTo = useCallback((target: View) => {
    cancelAnimationFrame(animation.current);
    const goal = clampView(target);
    if (reducedRef.current || typeof requestAnimationFrame !== "function") return setView(goal);
    const start = viewRef.current;
    const t0 = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - t0) / ANIMATION_MS);
      setView(lerpView(start, goal, t));
      if (t < 1) animation.current = requestAnimationFrame(step);
    };
    animation.current = requestAnimationFrame(step);
  }, []);
  useEffect(() => () => cancelAnimationFrame(animation.current), []);

  /** Client coordinates to view units (the SVG keeps its aspect ratio and is centred in its box). */
  const toView = useCallback((clientX: number, clientY: number): Pt => {
    const el = svgRef.current;
    const v = viewBox(viewRef.current);
    if (!el) return { x: v.x + v.w / 2, y: v.y + v.h / 2 };
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return { x: v.x + v.w / 2, y: v.y + v.h / 2 };
    const k = Math.min(r.width / v.w, r.height / v.h);
    return { x: v.x + (clientX - r.left - (r.width - v.w * k) / 2) / k, y: v.y + (clientY - r.top - (r.height - v.h * k) / 2) / k };
  }, []);
  const center = (): Pt => ({ x: viewRef.current.cx, y: viewRef.current.cy });

  const zoomToLonLat = useCallback(
    (bbox: [number, number, number, number], tight = false) => {
      const a = project([bbox[0], bbox[3]]);
      const b = project([bbox[2], bbox[1]]);
      animateTo(fitBox(a.x, a.y, b.x, b.y, tight ? 0.12 : 0.6));
    },
    [animateTo],
  );

  useEffect(() => {
    props.handleRef.current = {
      zoomIn: () => animateTo(zoomAround(viewRef.current, 1.6, center())),
      zoomOut: () => animateTo(zoomAround(viewRef.current, 1 / 1.6, center())),
      resetView: () => animateTo(HOME_VIEW),
      zoomToBounds: zoomToLonLat,
      capture: async () => {
        const svg = svgRef.current;
        if (!svg) return null;
        const rect = svg.getBoundingClientRect();
        const width = Math.max(1, Math.round(rect.width));
        const height = Math.max(1, Math.round(rect.height));
        const scale = 2;
        // Standalone image: token values inlined, always in the light theme (as the MapLibre export).
        const xml = inlineCssVars(new XMLSerializer().serializeToString(svg), LIGHT_TOKEN_VALUES);
        const url = URL.createObjectURL(new Blob([xml], { type: "image/svg+xml;charset=utf-8" }));
        try {
          const img = new Image();
          await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error("svg"));
            img.src = url;
          });
          const canvas = document.createElement("canvas");
          canvas.width = width * scale;
          canvas.height = height * scale;
          const ctx = canvas.getContext("2d");
          if (!ctx) return null;
          ctx.fillStyle = LIGHT_TOKEN_VALUES["--map-sea"] as string;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          Object.defineProperty(canvas, "clientWidth", { value: width });
          return canvas;
        } finally {
          URL.revokeObjectURL(url);
        }
      },
    } satisfies MapCanvasHandle;
    return () => {
      props.handleRef.current = null;
    };
  }, [animateTo, zoomToLonLat]);

  // A selected unit is brought into view when the map is zoomed in.
  useEffect(() => {
    if (selection?.kind !== "unit") return;
    const a = anchorOf(selection.code);
    if (a && viewRef.current.scale > 1) animateTo({ ...viewRef.current, cx: a.x, cy: a.y });
  }, [selection]);

  // Wheel zoom anchored at the cursor; a native listener, since React's wheel listener is passive and cannot stop the page scroll.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      cancelAnimationFrame(animation.current);
      const factor = Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? 0.02 : 0.0035));
      setView((v) => zoomAround(v, factor, toView(e.clientX, e.clientY)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [toView]);

  // Drag to pan, two fingers to pinch; a click that moved is not a click.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ moved: boolean; start: { x: number; y: number }; pinch?: { dist: number; view: View; mid: Pt } } | null>(null);
  const suppressClick = useRef(false);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if ((e.target as Element).closest?.("button")) return;
    suppressClick.current = false;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    cancelAnimationFrame(animation.current);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      gesture.current = { moved: true, start: a, pinch: { dist: Math.hypot(b.x - a.x, b.y - a.y) || 1, view: viewRef.current, mid: toView((a.x + b.x) / 2, (a.y + b.y) / 2) } };
    } else {
      gesture.current = { moved: false, start: { x: e.clientX, y: e.clientY } };
    }
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const last = pointers.current.get(e.pointerId);
    const g = gesture.current;
    if (!last || !g) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (g.pinch && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      setView(zoomAround(g.pinch.view, d / g.pinch.dist, g.pinch.mid));
      return;
    }
    if (!g.moved && Math.hypot(e.clientX - g.start.x, e.clientY - g.start.y) < DRAG_PX) return;
    if (!g.moved) {
      g.moved = true;
      setTip(null);
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        /* capture is optional */
      }
    }
    const v = viewRef.current;
    const k = fitOf(svgRef.current, v);
    setView(clampView({ ...v, cx: v.cx - (e.clientX - last.x) / k, cy: v.cy - (e.clientY - last.y) / k }));
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (gesture.current?.moved) suppressClick.current = true;
    if (pointers.current.size === 0) gesture.current = null;
    else if (gesture.current?.pinch) gesture.current = { moved: true, start: { x: e.clientX, y: e.clientY } };
  };
  const clicked = (fn: () => void) => () => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    fn();
  };
  const onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest?.("button")) return;
    e.preventDefault();
    animateTo(zoomAround(viewRef.current, e.shiftKey ? 1 / 2 : 2, toView(e.clientX, e.clientY)));
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const action = actionForKey(e.key);
    if (!action) return;
    e.preventDefault();
    if (action.type === "pan") {
      const v = viewRef.current;
      animateTo({ ...v, cx: v.cx + action.dx * px, cy: v.cy + action.dy * px });
    } else if (action.type === "zoom") animateTo(zoomAround(viewRef.current, action.delta > 0 ? 1.6 : 1 / 1.6, center()));
    else {
      if (action.type === "reset") animateTo(HOME_VIEW);
      props.onAction(action);
    }
  };

  // ---------------------------------------------------------------------- tooltips
  const localPoint = (clientX: number, clientY: number) => {
    const box = boxRef.current?.getBoundingClientRect();
    return box ? { x: clientX - box.left, y: clientY - box.top } : null;
  };
  const showCard = (e: React.MouseEvent, card: MapCard | null) => {
    if (gesture.current?.moved) return;
    const p = localPoint(e.clientX, e.clientY);
    setTip(card && p ? { ...p, card } : null);
  };
  const viewToLocal = (p: Pt) => {
    const el = svgRef.current;
    const box = boxRef.current?.getBoundingClientRect();
    if (!el || !box) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    const k = fitOf(el, view);
    return { x: r.left - box.left + (r.width - vb.w * k) / 2 + (p.x - vb.x) * k, y: r.top - box.top + (r.height - vb.h * k) / 2 + (p.y - vb.y) * k };
  };
  const leave = () => {
    setHover(null);
    setTip(null);
  };

  // ---------------------------------------------------------------------- drawing helpers
  const font = "var(--font)";
  const labelStyle = (sizePx: number, weight: number, ink = mapVar("labelInk")) =>
    ({ fontFamily: font, fontSize: sizePx * px, fontWeight: weight, fill: ink, paintOrder: "stroke", stroke: mapVar("labelHalo"), strokeWidth: 3 * px, strokeLinejoin: "round", pointerEvents: "none" }) as const;
  const showFlows = Boolean(flowLayer);
  const labelled = useMemo(() => units.filter((u) => u.priority || (props.unitLabels !== false && (props.states[u.code]?.slot ?? 0) > 0)), [units, props.unitLabels, props.states]);
  const pct = (p: Pt) => ({ left: `${((p.x - vb.x) / vb.w) * 100}%`, top: `${((p.y - vb.y) / vb.h) * 100}%` });

  // Alert badges keep clear of the printed labels and of each other: the first free spot around the anchor is used.
  const placedBadges = useMemo(() => {
    const boxes = labelled.map((u) => {
      const a = project(u.anchor ?? u.centroid);
      const w = u.name.length * 13 * 0.58 * px;
      return { x0: a.x - w / 2, y0: a.y - 13 * px, x1: a.x + w / 2, y1: a.y + 4 * px };
    });
    const out: { badge: (typeof badges)[number]; p: Pt }[] = [];
    for (const b of badges) {
      const base = project([b.lon, b.lat]);
      const hw = 22 * px;
      const hh = 34 * px;
      const hits = (x: number, y: number) => boxes.some((r) => x - hw < r.x1 && x + hw > r.x0 && y - hh < r.y1 && y > r.y0);
      let spot = base;
      search: for (const radius of [0, 30, 52, 76]) {
        for (let i = 0; i < (radius === 0 ? 1 : 8); i++) {
          const ang = -Math.PI / 4 + (i * Math.PI) / 4;
          const x = base.x + Math.cos(ang) * radius * px;
          const y = base.y + Math.sin(ang) * radius * px;
          if (!hits(x, y)) {
            spot = { x, y };
            break search;
          }
        }
      }
      boxes.push({ x0: spot.x - hw, y0: spot.y - hh, x1: spot.x + hw, y1: spot.y });
      out.push({ badge: b, p: spot });
    }
    return out;
  }, [badges, labelled, px]);

  const hatchId = `${uid}-hatch`;
  const dimmed = (id: string) => touching !== null && !touching.has(id);

  return (
    <div className="map-canvas-wrap map-svgwrap" ref={boxRef}>
      <div
        className="map-svgbox"
        role="group"
        tabIndex={0}
        aria-label={props.ariaLabel}
        aria-describedby={props.helpId}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
        onMouseLeave={leave}
      >
        <svg
          ref={svgRef}
          xmlns="http://www.w3.org/2000/svg"
          viewBox={`${vb.x.toFixed(2)} ${vb.y.toFixed(2)} ${vb.w.toFixed(2)} ${vb.h.toFixed(2)}`}
          className="map-svg"
          focusable="false"
        >
          <defs>
            <pattern id={hatchId} patternUnits="userSpaceOnUse" width={6 * px} height={6 * px} patternTransform="rotate(45)">
              <rect width={6 * px} height={6 * px} style={{ fill: mapVar("land") }} />
              <line x1="0" y1="0" x2="0" y2={6 * px} style={{ stroke: mapVar("nodata"), strokeWidth: 1.4 * px }} />
            </pattern>
          </defs>
          <g aria-hidden="true">
            <rect x={-W} y={-H} width={W * 3} height={H * 3} style={{ fill: mapVar("sea") }} />
            {contextLand ? <path d={contextLand} className="map-context-land" style={{ fill: mapVar("landMuted"), stroke: mapVar("coast"), strokeWidth: 0.8 * px, strokeLinejoin: "round" }} /> : null}
            {cells.map((c) => {
              const s = props.states[c.code];
              const unit = unitByCode.get(c.code);
              const fill = s?.nodata ? `url(#${hatchId})` : s && s.slot > 0 ? rampVar(s.slot) : mapVar("land");
              const hovered = hover?.kind === "unit" && hover.id === c.code;
              return (
                <path
                  key={c.code}
                  d={c.d}
                  data-code={c.code}
                  className="map-unit"
                  style={{ fill, stroke: mapVar("boundary"), strokeWidth: (hovered ? 2 : 0.8) * px, cursor: "pointer", opacity: touching && !hovered && hover?.kind === "unit" ? 0.82 : 1 }}
                  onClick={clicked(() => props.onSelect({ kind: "unit", code: c.code }))}
                  onMouseMove={(e) => {
                    if (hover?.kind !== "unit" || hover.id !== c.code) setHover({ kind: "unit", id: c.code });
                    showCard(e, props.tooltipFor({ kind: "unit", id: c.code }));
                  }}
                  onMouseLeave={leave}
                >
                  {unit ? <title>{unit.name}</title> : null}
                </path>
              );
            })}
            {landD ? <path d={landD} style={{ fill: "none", stroke: mapVar("coast"), strokeWidth: 1.4 * px, strokeLinejoin: "round", pointerEvents: "none" }} /> : null}
            {/* Priority units: dotted outline (legend "Régions prioritaires en pointillé"). */}
            {cells
              .filter((c) => unitByCode.get(c.code)?.priority)
              .map((c) => (
                <path key={`prio-${c.code}`} d={c.d} style={{ fill: "none", stroke: mapVar("labelInk"), strokeWidth: 1.3 * px, strokeDasharray: `${4 * px} ${3 * px}`, pointerEvents: "none", opacity: 0.75 }} />
              ))}
            {/* Alerts: thick danger outline over a halo, so that it reads on every class (badge kept, R-MP-4). */}
            {cells
              .filter((c) => (props.states[c.code]?.alert ?? 0) > 0)
              .map((c) => (
                <g key={`alert-${c.code}`} style={{ pointerEvents: "none" }}>
                  <path d={c.d} className="map-alert-halo" style={{ fill: "none", stroke: mapVar("alertHalo"), strokeWidth: 7 * px, strokeLinejoin: "round" }} />
                  <path d={c.d} style={{ fill: "none", stroke: mapVar("danger"), strokeWidth: (props.states[c.code]?.alert === 2 ? 3.5 : 2.5) * px, strokeLinejoin: "round" }} />
                </g>
              ))}
            {cells
              .filter((c) => (selection?.kind === "unit" && selection.code === c.code) || focusCode === c.code)
              .map((c) => {
                const selected = selection?.kind === "unit" && selection.code === c.code;
                return (
                  <g key={`sel-${c.code}`} style={{ pointerEvents: "none" }}>
                    <path d={c.d} style={{ fill: "none", stroke: mapVar("alertHalo"), strokeWidth: 5.5 * px, strokeLinejoin: "round" }} />
                    <path
                      d={c.d}
                      style={{ fill: "none", stroke: selected ? "var(--brand-deep)" : "var(--brand)", strokeWidth: (selected ? 2.6 : 2) * px, strokeDasharray: selected ? "none" : `${5 * px} ${3 * px}`, strokeLinejoin: "round" }}
                    />
                  </g>
                );
              })}
            {cities
              .filter((c) => !clusters.some((cl) => Math.hypot(cl.x - c.p.x, cl.y - c.p.y) < (radiusOf(cl) + 18) * px))
              .map((c) => (
                <g key={`city-${c.name}`} className="map-city">
                  <circle cx={c.p.x} cy={c.p.y} r={2.6 * px} style={{ fill: mapVar("labelHalo"), stroke: "var(--ink-2)", strokeWidth: 1.2 * px }} />
                  <text x={c.p.x + 5 * px} y={c.p.y + 3.5 * px} style={labelStyle(10.5, 500, "var(--ink-2)")}>
                    {c.name}
                  </text>
                </g>
              ))}
          </g>

          {showFlows && arcs.length > 0 ? (
            <g className="map-arcs" role="list" aria-label={props.flowsLabel}>
              {arcs.map((a) => {
                const geo = arcGeometry(a.from, a.to, 0.2, a.trimStart, a.trimEnd);
                const scaleMax = flowLayer?.scaleMax ?? a.value;
                const w = flowWidth(a.value, scaleMax);
                const out = a.direction === "out";
                const stroke = out ? mapVar("flowOut") : mapVar("flowIn");
                const faded = dimmed(a.id);
                const opacity = faded ? 0.12 : flowOpacity(a.value, scaleMax);
                const head = Math.max(7, w * 1.6 + 4) * px;
                const seconds = particleSeconds(a.value, scaleMax);
                const cycle = 18 * px;
                return (
                  <g key={a.id} role="listitem" className="map-arc" data-direction={a.direction}>
                    <path d={geo.d} aria-hidden="true" style={{ fill: "none", stroke: mapVar("labelHalo"), strokeWidth: (w + 2.5) * px, strokeOpacity: faded ? 0.1 : 0.55, strokeLinecap: "round", pointerEvents: "none" }} />
                    <path
                      d={geo.d}
                      role="button"
                      tabIndex={0}
                      aria-label={a.label}
                      className="map-arc-line"
                      style={{ fill: "none", stroke, strokeOpacity: opacity, strokeWidth: w * px, strokeLinecap: out ? "butt" : "round", strokeDasharray: out ? `${7 * px} ${4 * px}` : undefined, cursor: "pointer" }}
                      onMouseMove={(e) => {
                        if (hover?.kind !== "arc" || hover.id !== a.id) setHover({ kind: "arc", id: a.id });
                        showCard(e, { title: a.label, rows: [] });
                      }}
                      onMouseLeave={leave}
                      onFocus={() => {
                        setHover({ kind: "arc", id: a.id });
                        setTip({ ...viewToLocal(geo.mid), card: { title: a.label, rows: [] } });
                      }}
                      onBlur={leave}
                      onClick={clicked(() => (a.unitCode ? props.onSelect({ kind: "unit", code: a.unitCode }) : undefined))}
                      onKeyDown={(e) => {
                        if ((e.key === "Enter" || e.key === " ") && a.unitCode) {
                          e.preventDefault();
                          props.onSelect({ kind: "unit", code: a.unitCode });
                        }
                      }}
                    />
                    <path d={arrowHead(geo.tip, geo.angle, head)} aria-hidden="true" style={{ fill: stroke, fillOpacity: faded ? 0.15 : Math.min(1, opacity + 0.15), stroke: mapVar("labelHalo"), strokeWidth: 0.8 * px, pointerEvents: "none" }} />
                    {flowLayer?.particles && !reducedMotion && !faded && seconds > 0 ? (
                      <path
                        d={geo.d}
                        aria-hidden="true"
                        className="map-arc-particles"
                        style={{ fill: "none", stroke: mapVar("labelHalo"), strokeWidth: Math.max(1.5, w * 0.45) * px, strokeLinecap: "round", strokeDasharray: `${0.1 * px} ${cycle}`, pointerEvents: "none" }}
                      >
                        {/* One dash cycle (18 px) per period; particles cross the whole arc in `seconds` (shorter for larger flows). */}
                        <animate attributeName="stroke-dashoffset" from={String(cycle)} to="0" dur={`${Math.max(0.08, (18 * seconds) / Math.max(18, geo.length / px)).toFixed(2)}s`} repeatCount="indefinite" />
                      </path>
                    ) : null}
                  </g>
                );
              })}
            </g>
          ) : null}

          <g className="map-sites">
            {clusters.map((c) => {
              const r = radiusOf(c) * px;
              const single = c.sites.length === 1 ? (c.sites[0] as SiteNode) : null;
              const shape = single ? shapeOf(single.symbol) : "circle";
              const selected = single && selection?.kind === "site" && selection.id === single.id;
              const label = single ? single.name : (props.clusterLabel?.(c.sites.length) ?? nameOf(c));
              const activate = () => {
                if (single) return props.onSelect({ kind: "site", id: single.id });
                const lons = c.sites.map((s) => s.lon);
                const lats = c.sites.map((s) => s.lat);
                zoomToLonLat([Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)]);
              };
              return (
                <g
                  key={c.id}
                  className="map-site"
                  role="button"
                  tabIndex={0}
                  aria-label={props.siteLabel ? props.siteLabel({ name: label, count: c.sites.length, alert: c.alert }) : label}
                  style={{ cursor: "pointer" }}
                  onClick={clicked(activate)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      activate();
                    }
                  }}
                  onMouseMove={(e) => {
                    if (hover?.kind !== "site" || hover.id !== c.id) setHover({ kind: "site", id: c.id });
                    showCard(e, single ? props.tooltipFor({ kind: "site", id: single.id }) : (props.clusterCard?.(c.sites.map((s) => s.id)) ?? null));
                  }}
                  onMouseLeave={leave}
                >
                  {c.alert > 0 ? (
                    <>
                      <path d={symbolPath(shape, c.x, c.y, r + 4 * px)} style={{ fill: "none", stroke: mapVar("alertHalo"), strokeWidth: 6 * px }} />
                      <path d={symbolPath(shape, c.x, c.y, r + 4 * px)} style={{ fill: "none", stroke: mapVar("danger"), strokeWidth: (c.alert === 2 ? 3 : 2.2) * px }} />
                    </>
                  ) : null}
                  <path d={symbolPath(shape, c.x, c.y, r)} style={{ fill: mapVar("poeFill"), fillOpacity: 0.85, stroke: mapVar("poeStroke"), strokeWidth: 1.6 * px }} />
                  {selected ? <path d={symbolPath(shape, c.x, c.y, r + 3 * px)} style={{ fill: "none", stroke: "var(--brand-deep)", strokeWidth: 2.4 * px }} /> : null}
                  {!single ? (
                    <text x={c.x - r - 6 * px} y={c.y - r * 0.4} textAnchor="end" style={labelStyle(13, 700)}>
                      {label}
                    </text>
                  ) : view.scale > 2 || clusters.length <= 6 ? (
                    <text x={c.x + r + 5 * px} y={c.y + 4 * px} style={labelStyle(11.5, 600)}>
                      {single.name}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </g>

          <g aria-hidden="true">
            {labelled.map((u) => {
              const a = project(u.anchor ?? u.centroid);
              const bold = Boolean(u.priority);
              return (
                <text key={`lbl-${u.code}`} x={a.x} y={a.y + 3 * px} textAnchor="middle" style={labelStyle(bold ? 13 : 11.5, bold ? 700 : 600, bold ? mapVar("labelInk") : "var(--ink-2)")}>
                  {u.name}
                </text>
              );
            })}
            {showFlows
              ? (flowLayer?.abroad ?? [])
                  .filter((a) => arcs.some((arc) => arc.id.includes(`abroad:${a.key}`)))
                  .map((a) => {
                    const p = abroadAt(a.key);
                    return (
                      <g key={`abroad-${a.key}`}>
                        <circle cx={p.x} cy={p.y} r={3 * px} style={{ fill: "var(--ink-2)" }} />
                        <text x={p.x} y={p.y - 7 * px} textAnchor="middle" style={labelStyle(11.5, 600, "var(--ink-2)")}>
                          {a.label}
                        </text>
                      </g>
                    );
                  })
              : null}
          </g>
        </svg>
        {placedBadges
          .filter(({ p }) => p.x >= vb.x && p.x <= vb.x + vb.w && p.y >= vb.y && p.y <= vb.y + vb.h)
          .map(({ badge: b, p }) => (
            <button
              key={b.id}
              type="button"
              className={`map-badge map-badge-abs${b.critical ? " map-badge-critical" : ""}`}
              style={pct(p)}
              aria-label={b.label}
              onClick={(ev) => {
                ev.stopPropagation();
                props.onBadge(b);
              }}
            >
              <span aria-hidden="true">{`! ${b.count}`}</span>
            </button>
          ))}
      </div>
      {tip ? <MapTooltip card={tip.card} x={tip.x} y={tip.y} boxWidth={boxRef.current?.clientWidth} /> : null}
    </div>
  );
}

/** CSS pixels per view unit of the SVG element for a view (the zoom scale when the element is not laid out, as in tests). */
function fitOf(el: SVGSVGElement | null, v: View): number {
  const r = el?.getBoundingClientRect();
  const b = viewBox(v);
  if (!r || !r.width) return v.scale;
  return r.height ? Math.min(r.width / b.w, r.height / b.h) : r.width / b.w;
}
