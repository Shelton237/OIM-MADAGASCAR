import { z } from "zod";
import type { ReportParameters } from "@mdp/shared";
import { fail } from "../errors";
import type { ValuesResult } from "../providers";

/**
 * What may leave the platform towards an AI provider (R-RP-7): aggregated figures only. The payload is built from
 * indicator aggregates, then validated against a strict schema: any extra key, free-text field or overlong string
 * makes the request fail before anything is sent. The same object is shown to the user and logged.
 */

const code = z.string().max(100);
export const aiPayloadSchema = z
  .object({
    kind: z.literal("aggregate_narrative_request"),
    locale: z.enum(["fr", "en"]),
    period: z.object({ label: z.string().max(100), start: z.string().max(10), end: z.string().max(10) }).strict(),
    dataStates: z.array(z.string().max(30)).max(10),
    indicators: z
      .array(
        z
          .object({
            code,
            label: z.string().max(200),
            unit: z.string().max(50),
            values: z
              .array(z.object({ geography: z.string().max(200), value: z.number().finite().nullable(), previous: z.number().finite().nullable().optional() }).strict())
              .max(1000),
          })
          .strict(),
      )
      .max(500),
    sections: z.array(z.object({ key: z.string().max(100), instruction: z.string().max(500) }).strict()).max(50),
  })
  .strict();
export type AiPayload = z.infer<typeof aiPayloadSchema>;

const INSTRUCTIONS = {
  fr: "Rédige un premier jet d'analyse, factuel et prudent, uniquement à partir des chiffres agrégés fournis : chiffres notables, tendances, districts qui s'écartent de la tendance. N'invente aucun chiffre.",
  en: "Write a factual, cautious first-draft analysis using only the aggregated figures provided: notable figures, trends, districts diverging from the trend. Do not invent any figure.",
} as const;

export function buildAiPayload(input: { parameters: ReportParameters; result: ValuesResult; sectionKeys: string[] }): AiPayload {
  const { parameters: p, result } = input;
  const allowed = new Set<string>(p.states);
  const meta = new Map(result.indicators.map((i) => [i.code, i]));
  const byCode = new Map<string, { geography: string; value: number | null }[]>();
  const sorted = [...result.values]
    .filter((v) => allowed.has(v.dataState) && v.periodStart === p.period.start)
    .sort((a, b) => (a.indicatorCode + a.geographyCode < b.indicatorCode + b.geographyCode ? -1 : 1));
  for (const v of sorted) {
    const list = byCode.get(v.indicatorCode) ?? [];
    list.push({ geography: v.geographyCode === "*" ? "TOTAL" : v.geographyName, value: v.value });
    byCode.set(v.indicatorCode, list);
  }
  const payload: AiPayload = {
    kind: "aggregate_narrative_request",
    locale: p.locale,
    period: { label: p.period.label, start: p.period.start, end: p.period.end },
    dataStates: [...p.states].sort(),
    indicators: [...byCode].map(([c, values]) => ({ code: c, label: meta.get(c)?.label ?? c, unit: meta.get(c)?.unit ?? "", values })),
    sections: input.sectionKeys.map((key) => ({ key, instruction: INSTRUCTIONS[p.locale] })),
  };
  return assertAggregateOnly(payload);
}

/** Throws if the payload is not strictly an aggregate request. Exported for tests and as the last gate before sending. */
export function assertAggregateOnly(payload: unknown): AiPayload {
  const parsed = aiPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    throw fail("payload_not_aggregate", "validation_failed", "The AI payload is not restricted to aggregated figures", parsed.error.issues.slice(0, 5).map((i) => ({ path: i.path, message: i.message })));
  }
  return parsed.data;
}
