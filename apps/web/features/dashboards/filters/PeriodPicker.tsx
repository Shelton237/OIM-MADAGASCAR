"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { SelectField } from "@/features/shell/ui/Fields";
import { resolvePeriod } from "../lib/filters";
import type { PeriodPreset } from "../types";

const PRESETS: PeriodPreset[] = ["last7", "last30", "last90", "last365", "all"];

/** Global period filter of the fixed screens (Points de suivi, Enquete sante): there is no time slider there. */
export function PeriodPicker({ value, onChange }: { value: PeriodPreset; onChange: (next: PeriodPreset) => void }) {
  const t = useTranslations("dsb.filters");
  return (
    <SelectField label={t("period")} value={value} onChange={(e) => onChange(e.target.value as PeriodPreset)}>
      {PRESETS.map((p) => (
        <option key={p} value={p}>
          {t(`preset.${p}`)}
        </option>
      ))}
    </SelectField>
  );
}

/** Concrete dates for a preset, stable for the lifetime of the page. */
export function usePeriodDates(preset: PeriodPreset, validatedOnly = false) {
  const now = useMemo(() => new Date(), []);
  return useMemo(() => ({ ...resolvePeriod({ kind: "preset", preset }, now), validatedOnly: validatedOnly || undefined }), [preset, now, validatedOnly]);
}
