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
    expect(demoMeta.source).toMatch(/demonstration/i);
    expect(demoMeta.vintage).toBeTruthy();
  });
});
