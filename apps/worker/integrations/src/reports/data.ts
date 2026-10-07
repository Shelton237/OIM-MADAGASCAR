import { DEFAULT_EXPORTABLE_STATES, type ReportParameters } from "@mdp/shared";
import { sha256, stableStringify } from "../crypto";
import type { IndicatorValue, ValuesResult } from "../providers";

/** Geography code used by providers for "the whole selected scope" (project or filter total). */
export const TOTAL_GEOGRAPHY = "*";

export interface DraftForRender {
  id: string;
  sectionKey: string;
  text: string;
  status: "pending" | "accepted" | "edited" | "rejected";
}

export interface RenderInput {
  title: string;
  versionNo: number;
  project: { name: string; code: string };
  parameters: ReportParameters;
  result: ValuesResult;
  drafts: DraftForRender[];
  includePendingDrafts: boolean;
}

export interface RenderModel {
  /** Flat map: tag name to value, or to an array of row objects for loops. */
  data: Record<string, unknown>;
  /** What the version records as "data state" (R-RP-8). */
  dataState: {
    states: string[];
    provisional: boolean;
    dataAsOf: string;
    batchIds: string[];
    valueCount: number;
    valuesSha256: string;
  };
  usedDraftIds: string[];
  /** Tags that exist in the data (used to detect unknown placeholders in a template). */
  knownTags: Set<string>;
}

const LABELS = {
  fr: {
    draftPending: "Brouillon IA — à relire",
    draftReviewed: "Brouillon IA — relu",
    notice: "Données provisoires : ce document inclut des données non encore validées.",
    none: "—",
  },
  en: {
    draftPending: "AI draft — to be reviewed",
    draftReviewed: "AI draft — reviewed",
    notice: "Provisional data: this document includes data that is not yet validated.",
    none: "—",
  },
} as const;

export function formatNumber(value: number | null | undefined, locale: "fr" | "en"): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return LABELS[locale].none;
  return new Intl.NumberFormat(locale === "fr" ? "fr-FR" : "en-GB", { maximumFractionDigits: 2 }).format(value);
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function buildRenderModel(input: RenderInput): RenderModel {
  const { parameters: p, result } = input;
  const L = LABELS[p.locale];
  const data: Record<string, unknown> = {};
  const meta = new Map(result.indicators.map((i) => [i.code, i]));

  // Defence in depth: the provider must honour the state filter, the renderer enforces it again.
  const allowed = new Set<string>(p.states);
  const values = result.values.filter((v) => allowed.has(v.dataState));
  const sorted = [...values].sort(
    (a, b) =>
      cmp(a.indicatorCode, b.indicatorCode) ||
      cmp(a.geographyCode, b.geographyCode) ||
      cmp(a.periodStart, b.periodStart) ||
      cmp(a.periodEnd, b.periodEnd),
  );

  const byIndicator = new Map<string, IndicatorValue[]>();
  for (const v of sorted) {
    const list = byIndicator.get(v.indicatorCode) ?? [];
    list.push(v);
    byIndicator.set(v.indicatorCode, list);
  }

  for (const [code, list] of byIndicator) {
    const m = meta.get(code);
    data[`ind.${code}.label`] = m?.label ?? code;
    data[`ind.${code}.unit`] = m?.unit ?? "";
    // Latest period slice present for this indicator.
    const latestStart = list.reduce((max, v) => (v.periodStart > max ? v.periodStart : max), "");
    const latest = list.filter((v) => v.periodStart === latestStart);
    for (const v of latest) data[`ind.${code}@${v.geographyCode}`] = formatNumber(v.value, p.locale);
    const total = latest.find((v) => v.geographyCode === TOTAL_GEOGRAPHY) ?? (latest.length === 1 ? latest[0] : undefined);
    if (total) {
      data[`ind.${code}`] = formatNumber(total.value, p.locale);
      data[`ind.${code}.raw`] = total.value ?? "";
    }
    data[`by_geo.${code}`] = latest
      .filter((v) => v.geographyCode !== TOTAL_GEOGRAPHY)
      .map((v) => ({ geo_code: v.geographyCode, geo_name: v.geographyName, value: formatNumber(v.value, p.locale), value_raw: v.value ?? "", state: v.dataState }));
    data[`series.${code}`] = list
      .filter((v) => v.geographyCode === (total?.geographyCode ?? TOTAL_GEOGRAPHY))
      .map((v) => ({ period_start: v.periodStart, period_end: v.periodEnd, value: formatNumber(v.value, p.locale), value_raw: v.value ?? "" }));
  }
  // Indicators known to the provider but without values still resolve their label.
  for (const m of result.indicators) {
    data[`ind.${m.code}.label`] ??= m.label;
    data[`ind.${m.code}.unit`] ??= m.unit ?? "";
  }

  const provisional = p.states.some((s) => !(DEFAULT_EXPORTABLE_STATES as readonly string[]).includes(s));
  data["project.name"] = input.project.name;
  data["project.code"] = input.project.code;
  data["period.label"] = p.period.label;
  data["period.start"] = p.period.start;
  data["period.end"] = p.period.end;
  data["geography.label"] = p.geographyCodes?.length ? [...p.geographyCodes].sort(cmp).join(", ") : "";
  data["report.title"] = input.title;
  data["report.version"] = String(input.versionNo);
  data["data.states"] = [...p.states].sort(cmp).join(", ");
  data["data.as_of"] = result.dataAsOf;
  data["data.notice"] = provisional ? L.notice : "";

  // AI drafts: rejected never; pending only on explicit request; always carrying a draft mark (R-RP-4, R-RP-5).
  const usedDraftIds: string[] = [];
  const latestBySection = new Map<string, DraftForRender>();
  for (const d of input.drafts) latestBySection.set(d.sectionKey, d);
  for (const [key, d] of [...latestBySection].sort((a, b) => cmp(a[0], b[0]))) {
    if (d.status === "rejected") continue;
    if (d.status === "pending" && !input.includePendingDrafts) continue;
    const mark = d.status === "pending" ? L.draftPending : L.draftReviewed;
    data[`ai.${key}`] = `[${mark}] ${d.text}`;
    usedDraftIds.push(d.id);
  }

  const valuesSha256 = sha256(stableStringify(sorted));
  return {
    data,
    knownTags: new Set(Object.keys(data)),
    usedDraftIds,
    dataState: {
      states: [...p.states].sort(cmp),
      provisional,
      dataAsOf: result.dataAsOf,
      batchIds: [...result.batchIds].sort(cmp),
      valueCount: sorted.length,
      valuesSha256,
    },
  };
}
