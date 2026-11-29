import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminLevel, GeoMeta, GeoProvider } from "../api/types";
import { createReferenceGeoProvider } from "./providers";

const square = (x: number, y: number) => ({ type: "Polygon", coordinates: [[[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1], [x, y]]] });
const districts = {
  type: "FeatureCollection",
  features: [
    { type: "Feature", properties: { code: "XB-D1", name: "District One", level: "district", parentCode: "XB-R1" }, geometry: square(46, -16) },
    { type: "Feature", properties: { code: "XB-D2", name: "District Two", level: "district", parentCode: "XB-R1" }, geometry: square(47, -16) },
  ],
};

function fallback(): GeoProvider {
  return {
    getMeta: vi.fn(async (): Promise<GeoMeta> => ({
      provisional: true,
      source: "Demo",
      vintage: "demo-2026",
      levels: ["region", "district"] as AdminLevel[],
      landUrl: "/geo/demo-coast.geojson",
      contextUrl: "/geo/demo-context.geojson",
    })),
    getSource: vi.fn(async () => ({ kind: "geojson" as const, data: { type: "FeatureCollection" as const, features: [] } })),
    getUnits: vi.fn(async () => []),
    getLand: vi.fn(async () => ({ type: "FeatureCollection" as const, features: [] })),
    getContext: vi.fn(async () => ({ type: "FeatureCollection" as const, features: [] })),
  };
}

function stubFetch(routes: Record<string, unknown>) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      const body = routes[url];
      return body === undefined ? new Response("not found", { status: 404 }) : new Response(JSON.stringify(body), { status: 200 });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("boundaries imported into the reference data (R-GEO-4, R-MP-1)", () => {
  it("serves the imported polygons with their source and vintage, without the demonstration coast line", async () => {
    const calls = stubFetch({
      "/api/analytics/map/boundaries": { available: true, source: "National statistics office", vintage: "2024", levels: ["region", "district"] },
      "/api/analytics/map/boundaries/district": districts,
    });
    const fb = fallback();
    const geo = createReferenceGeoProvider({ fallback: fb });
    expect(await geo.getMeta()).toEqual({ provisional: false, source: "National statistics office", vintage: "2024", levels: ["region", "district"], contextUrl: "/geo/demo-context.geojson" });
    const source = await geo.getSource("district");
    expect(source.kind === "geojson" && source.data.features.map((f) => f.properties?.code)).toEqual(["XB-D1", "XB-D2"]);
    expect((await geo.getUnits("district")).map((u) => [u.code, u.parentCode])).toEqual([
      ["XB-D1", "XB-R1"],
      ["XB-D2", "XB-R1"],
    ]);
    expect(await geo.getLand!()).toBeNull();
    expect(fb.getSource).not.toHaveBeenCalled();
    // One request for the description, one per level (cached).
    expect(calls.filter((c) => c.endsWith("/district"))).toHaveLength(1);
  });

  it("falls back to the demonstration outlines, marked indicative, when nothing was imported or the API fails", async () => {
    stubFetch({ "/api/analytics/map/boundaries": { available: false } });
    const fb = fallback();
    const geo = createReferenceGeoProvider({ fallback: fb });
    expect(await geo.getMeta()).toMatchObject({ provisional: true, source: "Demo" });
    await geo.getSource("district");
    expect(fb.getSource).toHaveBeenCalledWith("district");
    expect(await geo.getLand!()).not.toBeNull();

    stubFetch({});
    const down = createReferenceGeoProvider({ fallback: fallback() });
    expect(await down.getMeta()).toMatchObject({ provisional: true });
  });
});
