import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type * as GeoJSON from "geojson";
import { describe, expect, it, vi } from "vitest";
import type { MapCanvasHandle, MapCanvasProps } from "./MapCanvas";
import SvgMapCanvas from "./SvgMapCanvas";

const square = (w: number, n: number): GeoJSON.Polygon => ({ type: "Polygon", coordinates: [[[w, n], [w + 1, n], [w + 1, n - 1], [w, n - 1], [w, n]]] });

const source = {
  kind: "geojson" as const,
  data: {
    type: "FeatureCollection" as const,
    features: [
      { type: "Feature" as const, properties: { code: "A", name: "Alpha" }, geometry: square(46, -16) },
      { type: "Feature" as const, properties: { code: "B", name: "Beta" }, geometry: square(47, -18) },
    ],
  },
};

const site = (siteId: string, name: string, lon: number, lat: number, value: number, symbol: string, alert = 0): GeoJSON.Feature<GeoJSON.Point> => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [lon, lat] },
  properties: { siteId, name, value, r: 10, symbol, alert },
});

function props(extra: Partial<MapCanvasProps> = {}): MapCanvasProps {
  const handleRef = { current: null as MapCanvasHandle | null };
  return {
    theme: "light",
    source,
    units: [
      { code: "A", name: "Alpha", centroid: [46.5, -16.5], bbox: [46, -17, 47, -16] },
      { code: "B", name: "Beta", centroid: [47.5, -18.5], bbox: [47, -19, 48, -18], priority: true },
    ],
    states: { A: { slot: 3, nodata: 0, alert: 0, provisional: 0 }, B: { slot: 0, nodata: 0, alert: 2, provisional: 0 } },
    sites: { type: "FeatureCollection", features: [site("s1", "Port", 46.31, -15.72, 40, "port"), site("s2", "Quai", 46.32, -15.74, 10, "port", 2)] },
    maxSiteValue: 40,
    selection: null,
    focusCode: null,
    badges: [{ id: "B", kind: "unit", lon: 47.5, lat: -18.5, count: 2, critical: true, label: "Alerte : 2 alertes - Beta" }],
    tooltipFor: (t) => ({ title: `card ${t.id}`, rows: [{ label: "Entrées", value: "12" }] }),
    clusterLabel: (count) => `Hub · ${count} points`,
    hubName: "Hub",
    flowsLabel: "Flux de la période",
    flowLayer: {
      data: [
        { id: "in:B:s1", direction: "in", unitCode: "B", abroadKey: null, siteId: "s1", value: 50, previous: 40 },
        { id: "in:abroad:XX", direction: "in", unitCode: null, abroadKey: "XX", siteId: null, value: 10, previous: 10 },
        { id: "out:A:s2", direction: "out", unitCode: "A", abroadKey: null, siteId: "s2", value: 20, previous: null },
      ],
      scaleMax: 60,
      abroad: [{ key: "XX", label: "Autres pays", anchor: [43.4, -12.9] }],
      particles: true,
      describe: ({ fromName, toName, value }) => `${fromName} -> ${toName}: ${value}`,
    },
    context: {
      type: "FeatureCollection",
      features: [
        { type: "Feature", properties: { kind: "land", name: "Comores" }, geometry: square(43.2, -11.4) },
        { type: "Feature", properties: { kind: "city", name: "Antananarivo" }, geometry: { type: "Point", coordinates: [47.52, -18.91] } },
        { type: "Feature", properties: { kind: "city", name: "Mahajanga" }, geometry: { type: "Point", coordinates: [46.32, -15.72] } },
      ],
    },
    reducedMotion: true,
    onSelect: vi.fn(),
    onBadge: vi.fn(),
    onAction: vi.fn(),
    ariaLabel: "Carte interactive de Madagascar",
    helpId: "help",
    handleRef,
    ...extra,
  };
}

const viewBoxOf = (container: HTMLElement) => container.querySelector("svg.map-svg")!.getAttribute("viewBox")!.split(" ").map(Number);

describe("SvgMapCanvas", () => {
  it("draws focusable arcs named after their origin and destination, grouping the close points into one hub", () => {
    const p = props();
    render(<SvgMapCanvas {...p} />);
    const list = screen.getByRole("list", { name: "Flux de la période" });
    const arcs = within(list).getAllByRole("button");
    expect(arcs.map((a) => a.getAttribute("aria-label"))).toEqual(["Beta -> Hub: 50", "Hub -> Alpha: 20", "Autres pays -> Hub: 10"]);
    for (const arc of arcs) expect(arc).toHaveAttribute("tabindex", "0");
    // Exits are dashed (never colour alone), entries are solid; both end with an arrowhead.
    const out = arcs.find((a) => a.getAttribute("aria-label")?.startsWith("Hub"))!;
    expect(out.closest("[data-direction]")).toHaveAttribute("data-direction", "out");
    expect((out as unknown as SVGElement).style.strokeDasharray).toBeTruthy();
    const inbound = arcs[0] as unknown as SVGElement;
    expect(inbound.style.strokeDasharray).toBeFalsy();
    expect(screen.getByRole("button", { name: "Hub · 2 points" })).toBeInTheDocument();
    expect(screen.getByText("Autres pays")).toBeInTheDocument();
  });

  it("selects the unit of an arc with the keyboard", () => {
    const p = props();
    render(<SvgMapCanvas {...p} />);
    const arc = screen.getByRole("button", { name: "Beta -> Hub: 50" });
    fireEvent.keyDown(arc, { key: "Enter" });
    expect(p.onSelect).toHaveBeenCalledWith({ kind: "unit", code: "B" });
  });

  it("highlights the flows of a hovered region, dims the others and shows its card", () => {
    const { container } = render(<SvgMapCanvas {...props()} />);
    fireEvent.mouseMove(container.querySelector('path[data-code="A"]')!);
    const own = screen.getByRole("button", { name: "Hub -> Alpha: 20" }) as unknown as SVGElement;
    const other = screen.getByRole("button", { name: "Beta -> Hub: 50" }) as unknown as SVGElement;
    expect(Number(other.style.strokeOpacity)).toBeCloseTo(0.12, 5);
    expect(Number(own.style.strokeOpacity)).toBeGreaterThan(0.3);
    expect(screen.getByText("card A")).toBeInTheDocument();
    expect(screen.getByText("Entrées")).toBeInTheDocument();
  });

  it("zooms with the wheel, the double click and the keyboard, and resets", () => {
    const p = props();
    const { container } = render(<SvgMapCanvas {...p} />);
    const box = screen.getByRole("group", { name: "Carte interactive de Madagascar" });
    const home = viewBoxOf(container);
    fireEvent.wheel(box, { deltaY: -200, clientX: 10, clientY: 10 });
    const wheeled = viewBoxOf(container);
    expect(wheeled[2]!).toBeLessThan(home[2]!);
    fireEvent.doubleClick(box, { clientX: 10, clientY: 10 });
    expect(viewBoxOf(container)[2]!).toBeLessThan(wheeled[2]!);
    box.focus();
    fireEvent.keyDown(box, { key: "-" });
    const out = viewBoxOf(container)[2]!;
    fireEvent.keyDown(box, { key: "0" });
    expect(p.onAction).toHaveBeenCalledWith({ type: "reset" });
    expect(viewBoxOf(container)).toEqual(home);
    expect(out).toBeGreaterThan(0);
  });

  it("zooms on the hub when it is activated, so that its points separate", () => {
    const { container } = render(<SvgMapCanvas {...props()} />);
    const home = viewBoxOf(container);
    fireEvent.click(screen.getByRole("button", { name: "Hub · 2 points" }));
    expect(viewBoxOf(container)[2]!).toBeLessThan(home[2]! / 10);
    expect(screen.getByRole("button", { name: "Port" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Quai" })).toBeInTheDocument();
  });

  it("draws alerts with a thick outline and halo, keeps the badge, and shows context land and cities", () => {
    const p = props();
    const { container } = render(<SvgMapCanvas {...p} />);
    expect(container.querySelectorAll(".map-alert-halo")).toHaveLength(1);
    const badge = screen.getByRole("button", { name: "Alerte : 2 alertes - Beta" });
    fireEvent.click(badge);
    expect(p.onBadge).toHaveBeenCalled();
    expect(container.querySelector(".map-context-land")).not.toBeNull();
    expect(screen.getByText("Antananarivo")).toBeInTheDocument();
    // The city under the hub is not printed twice.
    expect(screen.queryByText("Mahajanga")).not.toBeInTheDocument();
  });

  it("animates particles along the arcs only when motion is allowed and particles are on", () => {
    const { container, rerender } = render(<SvgMapCanvas {...props({ reducedMotion: false })} />);
    expect(container.querySelectorAll(".map-arc-particles").length).toBe(3);
    const p = props({ reducedMotion: false });
    rerender(<SvgMapCanvas {...p} flowLayer={{ ...p.flowLayer!, particles: false }} />);
    expect(container.querySelectorAll(".map-arc-particles")).toHaveLength(0);
    rerender(<SvgMapCanvas {...props({ reducedMotion: true })} />);
    expect(container.querySelectorAll(".map-arc-particles")).toHaveLength(0);
  });

  it("exposes zoom and fit commands through its handle", () => {
    const p = props();
    const { container } = render(<SvgMapCanvas {...p} />);
    const home = viewBoxOf(container);
    expect(p.handleRef.current).not.toBeNull();
    fireEvent.click(document.body);
    act(() => p.handleRef.current!.zoomToBounds([46.31, -15.74, 46.32, -15.72]));
    expect(viewBoxOf(container)[2]!).toBeLessThan(home[2]!);
  });
});
