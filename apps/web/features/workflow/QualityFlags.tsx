"use client";

import { useTranslations } from "next-intl";
import { StatusTag } from "@/features/shell/ui/Tags";
import { qualityFlagLabel } from "./labels";

/** Readable text of a quality flag (ADR-0019): known flag, failed rule on a field, or the raw code. */
export function useQualityFlagText(): (flag: string) => string {
  const t = useTranslations("valTrust");
  return (flag) => {
    const l = qualityFlagLabel(flag);
    if (l.kind === "rule") return t(`rule.${l.key}`, { field: l.field });
    if (l.kind === "flag") return t(`flag.${l.key}`);
    return l.field;
  };
}

/**
 * Quality flags as tags: anomalies in the warning tone, informational flags (how the record was normalised) in the
 * neutral tone. Word and glyph carry the meaning, never the colour alone (R-NF-20); the raw code is in the title.
 */
export function QualityFlagTags({ flags }: { flags: { flag: string; count?: number }[] }) {
  const t = useTranslations("valTrust");
  const text = useQualityFlagText();
  return (
    <>
      {flags.map(({ flag, count }) => {
        const label = text(flag);
        return (
          <span key={flag} title={flag}>
            <StatusTag tone={qualityFlagLabel(flag).anomaly ? "warning" : "neutral"}>{count === undefined ? label : t("flagCount", { label, count })}</StatusTag>{" "}
          </span>
        );
      })}
    </>
  );
}
