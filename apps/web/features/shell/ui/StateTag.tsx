"use client";

import { useTranslations } from "next-intl";
import { STATE_GLYPH, STATE_LABEL_KEY, type DataState } from "../lib/states";

/** Data state tag: the word plus a glyph that differs per state (00-design-system.md 5.5). */
export function StateTag({ state }: { state: DataState }) {
  const t = useTranslations("state");
  return (
    <span className="ui-tag ui-state-tag" data-state={state}>
      <span aria-hidden="true">{STATE_GLYPH[state]}</span>
      <span>{t(STATE_LABEL_KEY[state])}</span>
    </span>
  );
}
