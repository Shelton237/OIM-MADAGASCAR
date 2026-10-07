import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getMessages } from "@/messages";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : /\.tsx?$/.test(name) && !/\.test\./.test(name) ? [full] : [];
  });
}

function lookup(tree: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), tree);
}

/**
 * Guards against a missing translation: every statically written t("key") of the feature must exist in French
 * and English. Keys built from a variable (for example t(`preset.${p}`)) are covered by their parent object.
 */
describe("dashboards translations", () => {
  const files = walk(__dirname);
  // A file can declare several `t` (one per component, different namespaces): a key is fine under any of them.
  const used: { file: string; paths: string[] }[] = [];
  for (const file of files) {
    const src = readFileSync(file, "utf8");
    const namespaces = new Map<string, string[]>();
    for (const m of src.matchAll(/const (\w+) = useTranslations\("([\w.]+)"\)/g)) {
      namespaces.set(m[1] as string, [...(namespaces.get(m[1] as string) ?? []), m[2] as string]);
    }
    for (const [fn, list] of namespaces) {
      for (const m of src.matchAll(new RegExp("\\b" + fn + "\\(\\s*([\"`])([\\w.${}]+)\\1", "g"))) {
        const key = m[2] as string;
        const stem = key.includes("${") ? key.slice(0, key.indexOf("${")).replace(/\.$/, "") : key;
        used.push({ file, paths: list.map((ns) => `${ns}.${stem}`.replace(/\.$/, "")) });
      }
    }
  }

  it("finds the translation calls it checks", () => {
    expect(used.length).toBeGreaterThan(100);
  });

  for (const locale of ["fr", "en"] as const) {
    it(`defines every used key in ${locale}`, () => {
      const messages = getMessages(locale);
      const missing = used.filter(({ paths }) => paths.every((p) => lookup(messages, p) === undefined)).map((u) => u.paths.join(" | "));
      expect([...new Set(missing)]).toEqual([]);
    });
  }
});
