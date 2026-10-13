"use client";

import { useEffect, useRef } from "react";
import { useLocale } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";

/**
 * Business labels (indicator names, units, answer choices) come already localized from the analytics API, which
 * follows the interface language cookie. Query keys do not carry the language, so the cached answers are refetched
 * when the user switches language; otherwise the previous language would stay on screen until the next reload.
 */
export function useRefetchOnLocaleChange(prefix = "dash"): void {
  const locale = useLocale();
  const qc = useQueryClient();
  const previous = useRef(locale);
  useEffect(() => {
    if (previous.current === locale) return;
    previous.current = locale;
    void qc.invalidateQueries({ queryKey: [prefix] });
  }, [locale, qc, prefix]);
}
