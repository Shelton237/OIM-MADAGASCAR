import { z } from "zod";
import { DEFAULT_MIN_CELL_SIZE, reportLocaleSchema, type ReportParameters } from "@mdp/shared";
import { promptLocaleOf } from "./prompt";
import { fail } from "../errors";
import type { ValuesResult } from "../providers";

/**
 * What may leave the platform towards an AI provider (R-RP-7): aggregated figures only. The payload is built from
 * indicator aggregates, then validated against a strict schema: any extra key, free-text field or overlong string
 * makes the request fail before anything is sent. The same object is shown to the user and logged.
 *
 * Small cells (R-NF-15): values below the project's minimum cell size (`projects.settings.analytics.minCellSize`,
 * the threshold of the dashboards) are never sent; they become `null` with `suppressed: true`.
 */

const code = z.string().max(100);
export const aiPayloadSchema = z
  .object({
    kind: z.literal("aggregate_narrative_request"),
    /** Language of the drafts (fr, en or mg, ADR-0030). */
    locale: reportLocaleSchema,
    period: z.object({ label: z.string().max(100), start: z.string().max(10), end: z.string().max(10) }).strict(),
    dataStates: z.array(z.string().max(30)).max(10),
    /** Values computed on fewer records than this are suppressed. */
    smallCellThreshold: z.number().int().min(0).max(1000),
    indicators: z
      .array(
        z
          .object({
            code,
            label: z.string().max(200),
            unit: z.string().max(50),
            values: z
              .array(
                z
                  .object({
                    geography: z.string().max(200),
                    value: z.number().finite().nullable(),
                    previous: z.number().finite().nullable().optional(),
                    suppressed: z.literal(true).optional(),
                  })
                  .strict(),
              )
              .max(1000),
          })
          .strict(),
      )
      .max(500),
    sections: z.array(z.object({ key: z.string().max(100), instruction: z.string().max(500) }).strict()).max(50),
  })
  .strict();
export type AiPayload = z.infer<typeof aiPayloadSchema>;
type PayloadValue = AiPayload["indicators"][number]["values"][number];

/**
 * Section instruction used when neither the layout section nor the template provides one. Domain-neutral, written in
 * the language of the instructions (French for Malagasy drafts, whose language is imposed by the system prompt).
 */
export const DEFAULT_SECTION_INSTRUCTION = {
  fr: "Rédige un premier jet d'analyse factuel et prudent de cette section, uniquement à partir des chiffres agrégés fournis : chiffres notables, évolutions, zones qui s'écartent de l'ensemble.",
  en: "Write a factual, cautious first draft of this section using only the aggregated figures provided: notable figures, changes, areas that diverge from the whole.",
} as const;

/**
 * True when a value may not leave the platform: its base (number of records) is known and below the threshold, or,
 * base unknown, the value itself is a small count (between 0 and the threshold, both excluded).
 */
export function isSmallCell(value: number | null | undefined, base: number | null | undefined, threshold: number): boolean {
  if (threshold <= 0) return false;
  if (typeof base === "number" && Number.isFinite(base)) return base > 0 && base < threshold;
  if (typeof value !== "number") return false;
  const a = Math.abs(value);
  return a > 0 && a < threshold;
}

export function buildAiPayload(input: {
  parameters: ReportParameters;
  result: ValuesResult;
  sectionKeys: string[];
  /** Instruction per section key (layout `aiInstruction`); others get the default instruction. */
  instructions?: Record<string, string | undefined>;
  /** Minimum cell size of the project (default 5). */
  minCellSize?: number;
}): AiPayload {
  const { parameters: p, result } = input;
  const threshold = Math.min(1000, Math.max(0, Math.floor(input.minCellSize ?? DEFAULT_MIN_CELL_SIZE)));
  const allowed = new Set<string>(p.states);
  const meta = new Map(result.indicators.map((i) => [i.code, i]));
  const byCode = new Map<string, PayloadValue[]>();
  const sorted = [...result.values]
    .filter((v) => allowed.has(v.dataState) && v.periodStart === p.period.start)
    .sort((a, b) => (a.indicatorCode + a.geographyCode < b.indicatorCode + b.geographyCode ? -1 : 1));
  for (const v of sorted) {
    const list = byCode.get(v.indicatorCode) ?? [];
    const geography = v.geographyCode === "*" ? "TOTAL" : v.geographyName;
    // The provider marks small cells and their secondary cell (`suppressed`); the base rule stays as a second gate.
    list.push(v.suppressed || isSmallCell(v.value, v.base, threshold) ? { geography, value: null, suppressed: true } : { geography, value: v.value });
    byCode.set(v.indicatorCode, list);
  }
  const payload: AiPayload = {
    kind: "aggregate_narrative_request",
    locale: p.locale,
    period: { label: p.period.label, start: p.period.start, end: p.period.end },
    dataStates: [...p.states].sort(),
    smallCellThreshold: threshold,
    indicators: [...byCode].map(([c, values]) => ({ code: c, label: meta.get(c)?.label ?? c, unit: meta.get(c)?.unit ?? "", values })),
    sections: input.sectionKeys.map((key) => ({ key, instruction: (input.instructions?.[key]?.trim() || DEFAULT_SECTION_INSTRUCTION[promptLocaleOf(p.locale)]).slice(0, 500) })),
  };
  return assertAggregateOnly(payload);
}

/**
 * Throws if the payload is not strictly an aggregate request, or if a value flagged as suppressed still carries a
 * number. Exported for tests and as the last gate before sending.
 */
export function assertAggregateOnly(payload: unknown): AiPayload {
  const parsed = aiPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw fail("payload_not_aggregate", "validation_failed", "The AI payload is not restricted to aggregated figures", parsed.error.issues.slice(0, 5).map((i) => ({ path: i.path, message: i.message })));
  }
  for (const ind of parsed.data.indicators) {
    if (ind.values.some((v) => v.suppressed && (v.value !== null || (v.previous ?? null) !== null))) {
      throw fail("payload_not_aggregate", "validation_failed", "A suppressed small cell still carries a value", [{ path: ["indicators", ind.code], message: "small cell" }]);
    }
  }
  return parsed.data;
}
