import { describe, expect, it } from "vitest";
import { getMessages } from "@/messages";

const en = getMessages("en");
const fr = getMessages("fr");

function keys(value: unknown, prefix = ""): string[] {
  if (value === null || typeof value !== "object") return [prefix];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
}

describe("translation files", () => {
  it("define the same keys in French and English", () => {
    expect(keys(fr).sort()).toEqual(keys(en).sort());
  });

  it("have no empty value", () => {
    const empty = (obj: unknown, path = ""): string[] =>
      typeof obj === "string"
        ? obj.trim() === ""
          ? [path]
          : []
        : Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) => empty(v, path ? `${path}.${k}` : k));
    expect(empty(fr)).toEqual([]);
    expect(empty(en)).toEqual([]);
  });

  it("keep the same ICU placeholders in both languages", () => {
    const flatten = (obj: unknown, path = ""): Record<string, string> =>
      typeof obj === "string"
        ? { [path]: obj }
        : Object.entries(obj as Record<string, unknown>).reduce((acc, [k, v]) => ({ ...acc, ...flatten(v, path ? `${path}.${k}` : k) }), {});
    const names = (s: string) =>
      new Set(Array.from(s.matchAll(/\{(\w+)/g), (m) => m[1]).filter((n) => !["one", "other"].includes(n as string)));
    const f = flatten(fr);
    const e = flatten(en);
    for (const key of Object.keys(f)) {
      expect([...names(f[key] as string)].sort(), key).toEqual([...names(e[key] as string)].sort());
    }
  });
});
