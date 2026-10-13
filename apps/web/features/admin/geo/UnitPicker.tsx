"use client";

import { useEffect, useId, useState } from "react";
import { useTranslations } from "next-intl";
import { useQuery } from "@tanstack/react-query";
import { searchUnits } from "../kobo/api";

export interface PickedUnit {
  id: string;
  label: string;
}

/**
 * Unit search on the reference (accent and variant tolerant), as an input with a suggestion list. Clearing the
 * text clears the choice. Only a suggestion picked from the list counts as a choice.
 */
export function UnitPicker({
  label,
  help,
  error,
  value,
  onChange,
  onText,
}: {
  label: string;
  help?: string;
  error?: string | null;
  value: PickedUnit | null;
  onChange: (unit: PickedUnit | null) => void;
  /** Raw text, so a form can refuse text that was typed but not picked from the list. */
  onText?: (text: string) => void;
}) {
  const t = useTranslations("adm.geoImport");
  const tl = useTranslations("adm.geo.level");
  const id = useId();
  const [text, setText] = useState(value?.label ?? "");
  const [term, setTerm] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(text.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [text]);

  const found = useQuery({
    queryKey: ["admin", "geo", "search", term],
    queryFn: ({ signal }) => searchUnits(term, signal),
    enabled: term.length >= 2 && term !== value?.label,
  });
  const options = (found.data?.items ?? []).map((u) => ({
    id: u.id,
    label: `${u.name} (${tl(u.level)}${u.parentName ? ` · ${u.parentName}` : ""})`,
  }));

  return (
    <div className="ui-field">
      <label className="ui-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="ui-input"
        list={`${id}-list`}
        value={text}
        placeholder={t("sites.unitSearch")}
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={[help ? `${id}-help` : null, error ? `${id}-error` : null].filter(Boolean).join(" ") || undefined}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          onText?.(next);
          const match = options.find((o) => o.label === next);
          if (match) onChange(match);
          else if (next.trim() === "") onChange(null);
          else if (value && next !== value.label) onChange(null);
        }}
      />
      <datalist id={`${id}-list`}>
        {options.map((o) => (
          <option key={o.id} value={o.label} />
        ))}
      </datalist>
      {help ? (
        <span id={`${id}-help`} className="ui-help">
          {help}
        </span>
      ) : null}
      {error ? (
        <span id={`${id}-error`} className="ui-error">
          <span aria-hidden="true">!</span>
          <span>{error}</span>
        </span>
      ) : null}
    </div>
  );
}
