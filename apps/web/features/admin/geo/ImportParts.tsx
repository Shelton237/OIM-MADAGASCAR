"use client";

import { useId, useState, type ChangeEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { SelectField } from "@/features/shell/ui/Fields";
import type { CsvTable } from "./csv";
import { LIMITS, type RowIssue } from "./import-model";

/** Building blocks shared by the unit, boundary and site imports. Texts: `adm.geoImport`. */

const MB = 1024 * 1024;
export const toMb = (bytes: number) => Math.max(0.1, Math.round((bytes / MB) * 10) / 10);

/** File input with a label, help text and an inline error; refuses files over the browser reading limit. */
export function FilePicker({
  label,
  help,
  accept,
  onFile,
  error,
  disabled,
}: {
  label: string;
  help?: ReactNode;
  accept: string;
  onFile: (file: File) => void;
  error?: string | null;
  disabled?: boolean;
}) {
  const t = useTranslations("adm.geoImport");
  const id = useId();
  const [tooLarge, setTooLarge] = useState<string | null>(null);
  const shown = tooLarge ?? error ?? null;
  function onChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > LIMITS.maxFileBytes) {
      setTooLarge(t("fileTooLarge", { size: toMb(file.size), max: toMb(LIMITS.maxFileBytes) }));
      return;
    }
    setTooLarge(null);
    onFile(file);
  }
  return (
    <div className="ui-field">
      <label className="ui-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type="file"
        className="ui-input geo-file"
        accept={accept}
        disabled={disabled}
        aria-invalid={shown ? true : undefined}
        aria-describedby={[help ? `${id}-help` : null, shown ? `${id}-error` : null].filter(Boolean).join(" ") || undefined}
        onChange={onChange}
      />
      {help ? (
        <span id={`${id}-help`} className="ui-help">
          {help}
        </span>
      ) : null}
      {shown ? (
        <span id={`${id}-error`} className="ui-error" role="alert">
          <span aria-hidden="true">!</span>
          <span>{shown}</span>
        </span>
      ) : null}
    </div>
  );
}

/** One select per target field, listing the file's columns (by position, so duplicate headers stay distinct). */
export function ColumnMapping<F extends string>({
  fields,
  headers,
  mapping,
  label,
  required,
  onChange,
}: {
  fields: readonly F[];
  headers: string[];
  mapping: Record<F, number>;
  label: (field: F) => string;
  required: readonly F[];
  onChange: (next: Record<F, number>) => void;
}) {
  const t = useTranslations("adm.geoImport");
  return (
    <fieldset className="geo-mapping">
      <legend>{t("mapping")}</legend>
      <p className="small">{t("mappingHelp")}</p>
      <div className="geo-mapping-grid">
        {fields.map((f) => (
          <SelectField
            key={f}
            label={required.includes(f) ? t("requiredField", { label: label(f) }) : label(f)}
            value={String(mapping[f])}
            onChange={(e) => onChange({ ...mapping, [f]: Number(e.target.value) })}
          >
            <option value="-1">{t("noColumn")}</option>
            {headers.map((h, i) => (
              <option key={i} value={String(i)}>
                {h || t("columnN", { n: i + 1 })}
              </option>
            ))}
          </SelectField>
        ))}
      </div>
    </fieldset>
  );
}

/** First rows of the file as read, so the administrator can check the separator and the columns. */
export function CsvPreview({ table, rows = 5 }: { table: CsvTable; rows?: number }) {
  const t = useTranslations("adm.geoImport");
  const shown = table.rows.slice(0, rows);
  return (
    <div className="ui-tablewrap geo-preview">
      <table className="ui-table">
        <caption>{t("preview", { count: shown.length, total: table.rows.length })}</caption>
        <thead>
          <tr>
            <th scope="col">{t("line")}</th>
            {table.headers.map((h, i) => (
              <th key={i} scope="col">
                {h || t("columnN", { n: i + 1 })}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.line}>
              <td className="num">{r.line}</td>
              {table.headers.map((_, i) => (
                <td key={i}>{r.cells[i] ?? ""}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const SHOWN_ISSUES = 50;

/** Per-line problems; long lists are cut with a count of the rest. */
export function IssueList({ issues, title }: { issues: RowIssue[]; title: string }) {
  const t = useTranslations("adm.geoImport");
  if (issues.length === 0) return null;
  return (
    <div className="geo-issues">
      <p className="geo-issues-title">{title}</p>
      <ul>
        {issues.slice(0, SHOWN_ISSUES).map((i, n) => (
          <li key={`${i.line}-${i.key}-${n}`}>{t("issueLine", { line: i.line, message: t(`issue.${i.key}`, { value: i.value ?? "" }) })}</li>
        ))}
      </ul>
      {issues.length > SHOWN_ISSUES ? <p className="small">{t("issuesMore", { count: issues.length - SHOWN_ISSUES })}</p> : null}
    </div>
  );
}

/** Determinate progress of a chunked import, with a polite live text. */
export function ImportProgress({ done, total }: { done: number; total: number }) {
  const t = useTranslations("adm.geoImport");
  return (
    <div className="geo-progress">
      <progress max={total} value={done} aria-label={t("progressLabel")} />
      <span role="status" aria-live="polite" className="small">
        {t("progress", { done, total })}
      </span>
    </div>
  );
}

/** Counts of an import or of its dry run, as a definition list. */
export function ResultCounts({ title, items }: { title: string; items: { label: string; value: number }[] }) {
  return (
    <section className="geo-result" aria-label={title}>
      <h4>{title}</h4>
      <dl>
        {items.map((i) => (
          <div key={i.label}>
            <dt>{i.label}</dt>
            <dd className="num">{i.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Translates the English row errors of `POST /units/import` that the console knows; others are shown as sent. */
export function serverIssue(line: number, message: string): RowIssue {
  const m = /^Parent (region|district) with code "(.*)" not found$/.exec(message);
  if (m) return { line, key: m[1] === "region" ? "parentRegionNotFound" : "parentDistrictNotFound", value: m[2] ?? "" };
  return { line, key: "serverRejected", value: message };
}

/** A section card of the import tab. */
export function ImportCard({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="ui-card geo-card" aria-labelledby={id}>
      <h3 id={id}>{title}</h3>
      {children}
    </section>
  );
}
