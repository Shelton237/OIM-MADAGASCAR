"use client";

import { useLocale, useTranslations } from "next-intl";
import type { RoundSummary } from "@/features/shell/lib/context-api";
import { InfoGlyph, WarningGlyph } from "@/features/shell/ui/Glyph";
import { roundScope } from "../lib/filters";
import { formatIsoRange } from "../lib/format";

/**
 * States which round the figures of the screen cover. The round chosen in the header restricts every query to its
 * dates; "all rounds" restricts nothing and says so, and a round without dates is flagged instead of being ignored.
 */
export function RoundScopeNote({ round }: { round: RoundSummary | null | undefined }) {
  const t = useTranslations("dsb.scope");
  const locale = useLocale();
  const scope = roundScope(round);
  if (!round)
    return (
      <p className="small dsb-scope" role="status">
        <InfoGlyph /> {t("all")}
      </p>
    );
  if (!scope)
    return (
      <p className="small dsb-scope" role="status" data-tone="warning">
        <WarningGlyph /> {t("undated", { label: round.label })}
      </p>
    );
  return (
    <p className="small dsb-scope" role="status">
      <InfoGlyph /> {t("round", { label: round.label, range: formatIsoRange(scope.from, scope.to, locale) })}
    </p>
  );
}
