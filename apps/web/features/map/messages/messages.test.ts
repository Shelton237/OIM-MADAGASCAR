import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import demoMeta from "@/public/geo/demo-meta.json";
import en from "./en.json";
import fr from "./fr.json";

function flat(value: unknown, prefix = ""): Record<string, string> {
  if (typeof value === "string") return { [prefix]: value };
  return Object.entries(value as Record<string, unknown>).reduce((acc, [k, v]) => ({ ...acc, ...flat(v, prefix ? `${prefix}.${k}` : k) }), {});
}

describe("map messages", () => {
  const f = flat(fr);
  const e = flat(en);
  it("define the same keys in French and English, none empty", () => {
    expect(Object.keys(f).sort()).toEqual(Object.keys(e).sort());
    expect(Object.values(f).every((v) => v.trim() !== "")).toBe(true);
    expect(Object.values(e).every((v) => v.trim() !== "")).toBe(true);
  });
  it("keep the same placeholders", () => {
    const names = (s: string) => [...new Set(Array.from(s.matchAll(/\{(\w+)/g), (m) => m[1]).filter((n) => n !== "one" && n !== "other"))].sort();
    for (const key of Object.keys(f)) expect(names(f[key] as string), key).toEqual(names(e[key] as string));
  });
});

describe("demonstration boundaries", () => {
  it("are clearly marked provisional with a source and a vintage (R-GEO-4, Q15)", () => {
    expect(demoMeta.provisional).toBe(true);
    expect(demoMeta.source).toMatch(/indicatif/i);
    expect(demoMeta.vintage).toBeTruthy();
  });
});

describe("demonstration geometry", () => {
  it("uses the region codes MG-<NAME> and the 22 regions of the mockup", () => {
    const regions = JSON.parse(readFileSync(join(process.cwd(), "public", "geo", "demo-regions.geojson"), "utf8")) as { features: { properties: { code: string; name: string; priority: boolean } }[] };
    expect(regions.features).toHaveLength(22);
    for (const f of regions.features) expect(f.properties.code).toMatch(/^MG-[A-Z0-9-]+$/);
    const byName = new Map(regions.features.map((f) => [f.properties.name, f.properties]));
    expect(byName.get("Boeny")?.code).toBe("MG-BOENY");
    expect(byName.get("Analamanga")?.code).toBe("MG-ANALAMANGA");
    expect(byName.get("Diana")?.code).toBe("MG-DIANA");
    expect(regions.features.filter((f) => f.properties.priority).map((f) => f.properties.name).sort()).toEqual(["Analamanga", "Atsimo-Andrefana", "Atsinanana", "Boeny", "Diana"]);
  });

  it("declares the geographic context (neighbouring land, six main cities) as indicative data, referenced by the meta file", () => {
    expect((demoMeta as { contextUrl?: string }).contextUrl).toBe("/geo/demo-context.geojson");
    const context = JSON.parse(readFileSync(join(process.cwd(), "public", "geo", "demo-context.geojson"), "utf8")) as {
      metadata: { provisional: boolean; note: string };
      features: { properties: { kind: string; name: string }; geometry: { type: string } }[];
    };
    expect(context.metadata.provisional).toBe(true);
    expect(context.metadata.note).toMatch(/Natural Earth/);
    const cities = context.features.filter((f) => f.properties.kind === "city");
    expect(cities).toHaveLength(6);
    expect(cities.every((f) => f.geometry.type === "Point" && f.properties.name)).toBe(true);
    expect(context.features.filter((f) => f.properties.kind === "land").map((f) => f.properties.name)).toEqual(
      expect.arrayContaining(["Mozambique", "Mayotte", "La Réunion"]),
    );
  });
});
