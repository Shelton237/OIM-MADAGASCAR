"use client";

import type * as GeoJSON from "geojson";
import { useEffect, useMemo, useRef, useState } from "react";
import { actionForKey } from "../lib/keynav";
import { H, MOCK_COLORS, MOCK_RAMP, W, arcPath, arcWidth, fillIndex, hubRadius, project, ringContains, ringPath } from "../lib/flowmap";
import type { MapCanvasHandle, MapCanvasProps } from "./MapCanvas";
import { hubGroup } from "./HubInset";

type Ring = number[][];

function outerRings(g: GeoJSON.Geometry | null): Ring[] {
  if (!g) return [];
  if (g.type === "Polygon") return [g.coordinates[0] as Ring];
  if (g.type === "MultiPolygon") return g.coordinates.map((p) => p[0] as Ring);
  return [];
}

/**
 * Flow map drawn as SVG, as in the approved mockup (silhouette, regions filled with the 6-blue ramp, dotted priority
 * regions, bold labels, curved flow arcs towards the hub, orange hub circle). Same props as the MapLibre canvas.
 */
export default function SvgMapCanvas(props: MapCanvasProps) {
  const { theme, units, sites, selection, focusCode, badges, flows } = props;
  const k = MOCK_COLORS[theme];
  const ramp = MOCK_RAMP[theme];
  const boxRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const [zoom, setZoom] = useState({ scale: 1, cx: 0.5, cy: 0.5 });
  const [tooltip, setTooltip] = useState<{ x: number; y: number; text: string } | null>(null);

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
  const unitByCode = useMemo(() => new Map(units.map((u) => [u.code, u])), [units]);
  const anchorOf = (code: string) => {
    const u = unitByCode.get(code);
    return u ? project(u.anchor ?? u.centroid) : null;
  };

  const group = useMemo(
    () =>
      hubGroup(
        sites.features.map((f) => ({
          siteId: String(f.properties?.siteId),
          name: String(f.properties?.name),
          unitCode: String(f.properties?.unitCode),
          lon: f.geometry.coordinates[0] as number,
          lat: f.geometry.coordinates[1] as number,
          value: Number(f.properties?.value ?? 0),
        })),
      ),
    [sites],
  );
  const hubLonLat = group ? ([group.reduce((a, s) => a + s.lon, 0) / group.length, group.reduce((a, s) => a + s.lat, 0) / group.length] as [number, number]) : null;
  const hub = hubLonLat ? project(hubLonLat) : null;
  const hubValue = group ? group.reduce((a, s) => a + s.value, 0) : 0;
  const hubUnit = hubLonLat ? cells.find((c) => c.rings.some((r) => ringContains(r, hubLonLat)))?.code : undefined;

  const mode = flows?.mode ?? "origin";
  const values = flows?.values ?? {};
  const abroad = flows?.abroad ?? 0;
  const showFlows = mode !== "points";
  const mx = Math.max(1, ...Object.values(values), abroad);
  const total = Object.values(values).reduce((a, v) => a + v, 0) + abroad;

  const view = { w: W / zoom.scale, h: H / zoom.scale };
  const vx = Math.min(W - view.w, Math.max(0, zoom.cx * W - view.w / 2));
  const vy = Math.min(H - view.h, Math.max(0, zoom.cy * H - view.h / 2));

  useEffect(() => {
    props.handleRef.current = {
      zoomIn: () => setZoom((z) => ({ ...z, scale: Math.min(6, z.scale * 1.5) })),
      zoomOut: () => setZoom((z) => ({ ...z, scale: Math.max(1, z.scale / 1.5) })),
      resetView: () => setZoom({ scale: 1, cx: 0.5, cy: 0.5 }),
      capture: async () => {
        const svg = svgRef.current;
        if (!svg) return null;
        const rect = svg.getBoundingClientRect();
        const width = Math.max(1, Math.round(rect.width));
        const height = Math.max(1, Math.round(rect.height));
        const scale = 2;
        const xml = new XMLSerializer().serializeToString(svg);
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
          ctx.fillStyle = MOCK_COLORS.light.sea;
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
  }, []);

  // A selected unit is brought into view.
  useEffect(() => {
    if (selection?.kind !== "unit") return;
    const a = anchorOf(selection.code);
    if (a && zoom.scale > 1) setZoom((z) => ({ ...z, cx: a.x / W, cy: a.y / H }));
  }, [selection]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const action = actionForKey(e.key);
    if (!action) return;
    e.preventDefault();
    if (action.type === "pan") setZoom((z) => ({ ...z, cx: z.cx + (action.dx / 400) / z.scale, cy: z.cy + (action.dy / 400) / z.scale }));
    else if (action.type === "zoom") setZoom((z) => ({ ...z, scale: Math.min(6, Math.max(1, action.delta > 0 ? z.scale * 1.5 : z.scale / 1.5)) }));
    else props.onAction(action);
  };

  const showTip = (e: React.MouseEvent, target: { kind: "unit" | "site"; id: string }) => {
    const text = props.tooltipFor(target);
    const box = boxRef.current?.getBoundingClientRect();
    if (!text || !box) return setTooltip(null);
    setTooltip({ x: e.clientX - box.left, y: e.clientY - box.top, text });
  };

  // Alert badges keep clear of every printed label: the first free spot around the anchor is used.
  const labelBoxes = useMemo(() => {
    const boxes: { x0: number; y0: number; x1: number; y1: number }[] = [];
    const add = (cx: number, baseY: number, text: string, size: number, anchor: "middle" | "end") => {
      const w = text.length * size * 0.58;
      const x0 = anchor === "middle" ? cx - w / 2 : cx - w;
      boxes.push({ x0, y0: baseY - size, x1: x0 + w, y1: baseY + size * 0.3 });
    };
    for (const u of units) {
      const v = values[u.code] ?? 0;
      if (!u.priority && (!showFlows || v <= 0)) continue;
      const a = project(u.anchor ?? u.centroid);
      add(a.x, a.y + 3, u.name, 15, "middle");
    }
    if (hub && group) {
      add(hub.x - 8, hub.y - 14, props.clusterLabel?.(group.length) ?? "", 15, "end");
      const r = hubRadius(hubValue, flows?.hubScale ?? Math.max(1, props.maxSiteValue * 4));
      boxes.push({ x0: hub.x - r, y0: hub.y - r, x1: hub.x + r, y1: hub.y + r });
    }
    return boxes;
  }, [units, values, showFlows, hub, group, hubValue, flows, props.maxSiteValue, props.clusterLabel]);
  const placeBadge = (base: { x: number; y: number }, taken: { x0: number; y0: number; x1: number; y1: number }[]) => {
    const hw = 22, hh = 36;
    const hits = (x: number, y: number) =>
      [...labelBoxes, ...taken].some((b) => x - hw < b.x1 && x + hw > b.x0 && y - hh < b.y1 && y > b.y0);
    for (const r of [0, 34, 56, 80]) {
      for (let i = 0; i < (r === 0 ? 1 : 8); i++) {
        const ang = (-Math.PI / 4) + (i * Math.PI) / 4 + (i === 0 ? 0 : 0);
        const x = base.x + Math.cos(ang) * r, y = base.y + Math.sin(ang) * r;
        if (!hits(x, y)) return { x, y };
      }
    }
    return base;
  };
  const placedBadges: { x0: number; y0: number; x1: number; y1: number }[] = [];
  const pct = (x: number, y: number) => ({ left: `${((x - vx) / view.w) * 100}%`, top: `${((y - vy) / view.h) * 100}%` });
  const labelSize = 15 / Math.sqrt(zoom.scale);
  const softSize = 12.5 / Math.sqrt(zoom.scale);
  const halo = { paintOrder: "stroke", stroke: k.surface, strokeWidth: 3, pointerEvents: "none" } as const;
  const font = "var(--font-sans, 'Figtree', 'Manrope', system-ui, sans-serif)";

  return (
    <div className="map-canvas-wrap map-svgwrap" ref={boxRef} style={{ background: k.sea }}>
      <div
        className="map-svgbox"
        role="group"
        tabIndex={0}
        aria-label={props.ariaLabel}
        aria-describedby={props.helpId}
        onKeyDown={onKeyDown}
        onMouseLeave={() => setTooltip(null)}
      >
        <svg ref={svgRef} xmlns="http://www.w3.org/2000/svg" viewBox={`${vx} ${vy} ${view.w} ${view.h}`} className="map-svg" role="img" aria-label={props.ariaLabel}>
          {cells.map((c) => {
            const v = values[c.code] ?? 0;
            const idx = showFlows && v > 0 ? fillIndex(v, mx) : -1;
            const unit = unitByCode.get(c.code);
            const selected = selection?.kind === "unit" && selection.code === c.code;
            const focused = focusCode === c.code;
            return (
              <path
                key={c.code}
                d={c.d}
                data-code={c.code}
                style={{
                  fill: idx >= 0 ? ramp[idx] : k.land,
                  stroke: selected ? k.amber : focused ? k.cobalt : unit?.priority ? k.navy : k.surface,
                  strokeWidth: selected ? 2.2 : unit?.priority ? 1.8 : focused ? 2 : 0.8,
                  strokeDasharray: selected ? "none" : unit?.priority || focused ? "5 3" : "none",
                  cursor: "pointer",
                }}
                onClick={() => props.onSelect({ kind: "unit", code: c.code })}
                onMouseMove={(e) => showTip(e, { kind: "unit", id: c.code })}
                onMouseLeave={() => setTooltip(null)}
              />
            );
          })}
          {landD ? <path d={landD} style={{ fill: "none", stroke: k.coast, strokeWidth: 1.6, strokeLinejoin: "round", pointerEvents: "none" }} /> : null}
          {showFlows
            ? units.map((u) => {
                const v = values[u.code] ?? 0;
                if (!u.priority && v <= 0) return null;
                const a = project(u.anchor ?? u.centroid);
                const bold = !!u.priority;
                return (
                  <text key={u.code} x={a.x.toFixed(1)} y={(a.y + 3).toFixed(1)} textAnchor="middle" style={{ ...halo, fontFamily: font, fontSize: bold ? labelSize : softSize, fontWeight: bold ? 700 : 600, fill: bold ? k.ink : k.ink2 }}>
                    {u.name}
                  </text>
                );
              })
            : units
                .filter((u) => u.priority)
                .map((u) => {
                  const a = project(u.anchor ?? u.centroid);
                  return (
                    <text key={u.code} x={a.x.toFixed(1)} y={(a.y + 3).toFixed(1)} textAnchor="middle" style={{ ...halo, fontFamily: font, fontSize: labelSize, fontWeight: 700, fill: k.ink }}>
                      {u.name}
                    </text>
                  );
                })}
          {showFlows && hub
            ? [
                ...Object.entries(values)
                  .filter(([code, v]) => v > 0 && code !== hubUnit)
                  .map(([code, v]) => ({ key: code, v, from: anchorOf(code), name: unitByCode.get(code)?.name ?? code })),
                ...(abroad > 0 ? [{ key: "abroad", v: abroad, from: project(flows?.abroadAt ?? [43.4, -12.9]), name: flows?.abroadLabel ?? "" }] : []),
              ].map((a) => {
                if (!a.from) return null;
                const out = mode === "destination";
                const from = out ? hub : a.from;
                const to = out ? a.from : hub;
                return (
                  <path
                    key={`arc-${a.key}`}
                    d={arcPath(from, to)}
                    style={{ fill: "none", stroke: out ? k.amber : k.cobalt, strokeLinecap: "round", opacity: 0.55, strokeWidth: arcWidth(a.v, total), pointerEvents: "none" }}
                  />
                );
              })
            : null}
          {showFlows && abroad > 0 ? (
            <text x={project(flows?.abroadAt ?? [43.4, -12.9]).x.toFixed(1)} y={(project(flows?.abroadAt ?? [43.4, -12.9]).y - 8).toFixed(1)} textAnchor="middle" style={{ ...halo, fontFamily: font, fontSize: softSize, fontWeight: 600, fill: k.ink2 }}>
              {flows?.abroadLabel}
            </text>
          ) : null}
          {hub && group ? (
            <>
              <circle
                cx={hub.x.toFixed(1)}
                cy={hub.y.toFixed(1)}
                r={hubRadius(hubValue, flows?.hubScale ?? Math.max(1, props.maxSiteValue * 4)).toFixed(1)}
                style={{ fill: k.amber, fillOpacity: 0.3, stroke: k.amber, strokeWidth: 1.5, cursor: "pointer" }}
                onClick={() => {
                  const top = [...group].sort((a, b) => b.value - a.value)[0];
                  if (top) props.onSelect({ kind: "site", id: top.siteId });
                }}
                onMouseMove={(e) => {
                  const top = group[0];
                  if (top) showTip(e, { kind: "site", id: top.siteId });
                }}
              />
              <text x={(hub.x - 8).toFixed(1)} y={(hub.y - 14).toFixed(1)} textAnchor="end" style={{ ...halo, fontFamily: font, fontSize: labelSize, fontWeight: 700, fill: k.ink }}>
                {props.clusterLabel?.(group.length)}
              </text>
            </>
          ) : null}
        </svg>
        {badges.map((b) => {
          const p = placeBadge(project([b.lon, b.lat]), placedBadges);
          placedBadges.push({ x0: p.x - 22, y0: p.y - 36, x1: p.x + 22, y1: p.y });
          return (
            <button
              key={b.id}
              type="button"
              className={`map-badge map-badge-abs${b.critical ? " map-badge-critical" : ""}`}
              style={pct(p.x, p.y)}
              aria-label={b.label}
              onClick={(ev) => {
                ev.stopPropagation();
                props.onBadge(b);
              }}
            >
              {`! ${b.count}`}
            </button>
          );
        })}
      </div>
      {tooltip ? (
        <div className="map-tooltip" style={{ left: tooltip.x + 12, top: tooltip.y + 12 }} role="presentation">
          {tooltip.text}
        </div>
      ) : null}
    </div>
  );
}
