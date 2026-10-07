import { createHash } from "node:crypto";

/**
 * Normalised matching key for place names: lower case, accents removed, every run of non-alphanumeric characters
 * becomes one space. "Ambovombe-Androy", "AMBOVOMBE  Androy" and "Ambovombé Androy" share the same key.
 */
export function normaliseKey(label: string): string {
  return label
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function bigrams(s: string): Map<string, number> {
  const padded = ` ${s} `;
  const out = new Map<string, number>();
  for (let i = 0; i < padded.length - 1; i++) {
    const g = padded.slice(i, i + 2);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/** Dice coefficient on character bigrams, 0..1. Used only to rank suggestions for a human; never to resolve. */
export function similarity(a: string, b: string): number {
  const ka = normaliseKey(a);
  const kb = normaliseKey(b);
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  const A = bigrams(ka);
  const B = bigrams(kb);
  let inter = 0;
  for (const [g, n] of A) inter += Math.min(n, B.get(g) ?? 0);
  const total = ka.length + 1 + (kb.length + 1);
  return (2 * inter) / total;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** JSON with sorted object keys: equal content gives equal text whatever the key order. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(",")}}`;
}

export function truncate(s: string, max = 500): string {
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

/** PostgreSQL array literal for a bound parameter (`${pgArray(ids)}::uuid[]`). */
export function pgArray(values: readonly (string | number)[]): string {
  return `{${values.map((v) => `"${String(v).replace(/(["\\])/g, "\\$1")}"`).join(",")}}`;
}
