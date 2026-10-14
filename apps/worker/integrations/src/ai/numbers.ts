import type { AiPayload } from "./payload";

/**
 * Number check of AI drafts (hallucination guard for official reports). Every number written by the model is compared
 * with the numbers of the payload it received: values, previous values and the percentage change between them. A
 * number that matches none of them, even after rounding, is reported as "to check". Nothing is blocked: the check only
 * informs the person who reviews the draft.
 *
 * Accepted writings: "34 546" (space, no-break or narrow no-break space), "34,546", "34546", "12,5 %", "12.5%",
 * "1 234,5", "1,234.5". "34,546" is ambiguous (English thousands or French decimals): both readings are tried.
 * Ignored: integers up to 10 (often words or ranks) and years 1900 to 2100.
 */

export interface DraftChecks {
  unverifiedNumbers: string[];
}

export interface FoundNumber {
  /** As written in the text. */
  raw: string;
  /** Possible values (absolute), several when the writing is ambiguous. */
  candidates: number[];
  percent: boolean;
}

const SPACES = "\\u0020\\u00A0\\u202F";
const NUMBER_RE = new RegExp(
  `(?<![\\p{L}\\d.,])(\\d{1,3}(?:[${SPACES}]\\d{3})+|\\d{1,3}(?:,\\d{3})+|\\d+)(?:([.,])(\\d+))?(?!\\d)(\\s?%)?`,
  "gu",
);

export function extractNumbers(text: string): FoundNumber[] {
  const out: FoundNumber[] = [];
  for (const m of text.matchAll(NUMBER_RE)) {
    const intPart = m[1] as string;
    const sep = m[2];
    const dec = m[3];
    const percent = Boolean(m[4]);
    const raw = m[0].trim();
    const candidates = new Set<number>();
    if (intPart.includes(",")) {
      const plain = Number(intPart.replace(/,/g, ""));
      const groups = intPart.split(",");
      if (sep === ".") candidates.add(Number(`${plain}.${dec}`));
      else if (sep === ",") {
        // "1,234,5": not a usual writing; keep the integer reading only.
        candidates.add(plain);
      } else {
        candidates.add(plain);
        // "34,546": also a French decimal when there is exactly one comma.
        if (groups.length === 2) candidates.add(Number(`${groups[0]}.${groups[1]}`));
      }
    } else {
      const plain = intPart.replace(new RegExp(`[${SPACES}]`, "g"), "");
      candidates.add(dec !== undefined ? Number(`${plain}.${dec}`) : Number(plain));
    }
    const values = [...candidates].filter((n) => Number.isFinite(n));
    if (!values.length) continue;
    const integerOnly = dec === undefined && values.every((v) => Number.isInteger(v));
    if (integerOnly && !percent && values.every((v) => v <= 10)) continue;
    if (integerOnly && !percent && values.length === 1 && (values[0] as number) >= 1900 && (values[0] as number) <= 2100) continue;
    out.push({ raw, candidates: values, percent });
  }
  return out;
}

const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

/** Every number the model may legitimately write: payload values and their usual roundings. */
export function referenceNumbers(payload: AiPayload): number[] {
  const refs = new Set<number>();
  const add = (v: number | null | undefined) => {
    if (typeof v !== "number" || !Number.isFinite(v)) return;
    const a = Math.abs(v);
    refs.add(a);
    refs.add(round(a, 0));
    refs.add(round(a, 1));
    refs.add(round(a, 2));
    refs.add(Math.trunc(a));
  };
  for (const ind of payload.indicators) {
    for (const v of ind.values) {
      add(v.value);
      add(v.previous ?? null);
      if (typeof v.value === "number" && typeof v.previous === "number" && v.previous !== 0) {
        const change = ((v.value - v.previous) / Math.abs(v.previous)) * 100;
        add(round(change, 0));
        add(round(change, 1));
      }
    }
  }
  // Numbers of the period ("Semaine 11", "2026-W02") and the small-cell threshold.
  for (const s of [payload.period.label, payload.period.start, payload.period.end]) for (const n of extractNumbers(s)) n.candidates.forEach((c) => refs.add(c));
  refs.add(payload.smallCellThreshold);
  return [...refs];
}

export function checkDraftNumbers(text: string, payload: AiPayload): DraftChecks {
  const refs = referenceNumbers(payload);
  const known = (c: number) => refs.some((r) => Math.abs(r - c) < 1e-9);
  const unverified: string[] = [];
  for (const n of extractNumbers(text)) {
    if (n.candidates.some(known)) continue;
    if (!unverified.includes(n.raw)) unverified.push(n.raw);
  }
  return { unverifiedNumbers: unverified.slice(0, 50) };
}
