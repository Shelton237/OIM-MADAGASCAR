import ExcelJS from "exceljs";
import type { KoboChoice, KoboContent, KoboRow } from "./kobo";

/**
 * XLSForm (.xlsx) reader (ADR-0023): converts the `survey`, `choices` and `settings` sheets into the shape the KoBo API
 * returns for an asset (`content.survey`, `content.choices`, `content.settings`, `content.translations`), so that the
 * existing schema derivation and versioning (`derive.ts`, `forms.ts`) work on a form the platform has not seen in KoBo
 * yet. Nothing here is specific to a questionnaire: the file is the only input.
 */

export type XlsformErrorCode = "invalid_file" | "missing_sheet" | "missing_column" | "missing_id_string" | "empty_survey";

export class XlsformError extends Error {
  constructor(
    readonly code: XlsformErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "XlsformError";
  }
}

export type ChoiceListIssueReason = "placeholder" | "external" | "missing";

export interface ChoiceListIssue {
  listName: string;
  /**
   * `placeholder`: the list has at most one value, typically a stand-in such as `region=region` for a list KoBo loads
   * otherwise; `external`: the questions using it read an attached file (`search('file')` appearance); `missing`: no
   * such list in the choices sheet.
   */
  reason: ChoiceListIssueReason;
  /** Name of the attached file for an `external` list. */
  source?: string;
  /** Question paths using the list. */
  questions: string[];
}

export interface ParsedXlsform {
  content: KoboContent;
  idString: string;
  version: string | null;
  title: string | null;
  defaultLanguage: string | null;
  /** Translation names as in the column headers (`French(fr)`), default language first. */
  languages: string[];
  choiceListIssues: ChoiceListIssue[];
  warnings: string[];
  /** Number of survey rows that define a question, group or repeat. */
  rowCount: number;
}

export const ID_STRING_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Cell content as trimmed text: rich text, formulas, hyperlinks, dates and numbers are flattened. */
export function cellText(value: ExcelJS.CellValue | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    const v = value as unknown as Record<string, unknown>;
    if (Array.isArray(v.richText)) return (v.richText as { text?: string }[]).map((r) => r.text ?? "").join("").trim();
    if ("result" in v) return cellText(v.result as ExcelJS.CellValue);
    if (typeof v.text === "string") return v.text.trim();
    if (v.text && typeof v.text === "object" && Array.isArray((v.text as { richText?: unknown }).richText)) return cellText(v.text as ExcelJS.CellValue);
    if (typeof v.hyperlink === "string") return v.hyperlink.trim();
  }
  return "";
}

interface Sheet {
  header: string[];
  rows: Record<string, string>[];
}

function readSheet(ws: ExcelJS.Worksheet | undefined): Sheet | null {
  if (!ws) return null;
  const header: string[] = [];
  const headerRow = ws.getRow(1);
  headerRow.eachCell({ includeEmpty: true }, (cell, col) => {
    header[col - 1] = cellText(cell.value).replace(/\s+/g, " ");
  });
  const rows: Record<string, string>[] = [];
  ws.eachRow({ includeEmpty: false }, (row, number) => {
    if (number === 1) return;
    const out: Record<string, string> = {};
    let any = false;
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      const key = header[col - 1];
      if (!key) return;
      const text = cellText(cell.value);
      if (!text) return;
      out[key] = text;
      any = true;
    });
    if (any) rows.push(out);
  });
  return { header: header.filter(Boolean), rows };
}

/** `label::French(fr)` -> { base: "label", language: "French(fr)" }; `label` -> { base: "label", language: null }. */
function splitHeader(h: string): { base: string; language: string | null } {
  const m = /^([^:]+?)\s*::\s*(.+)$/.exec(h);
  if (m) return { base: (m[1] as string).trim().toLowerCase(), language: (m[2] as string).trim() };
  // Older XLSForm dialect: `label:French` with one colon.
  const n = /^(label|hint|constraint_message|required_message|guidance_hint|image|audio|video)\s*:\s*(.+)$/i.exec(h);
  if (n) return { base: (n[1] as string).toLowerCase(), language: (n[2] as string).trim() };
  return { base: h.trim().toLowerCase(), language: null };
}

const TRANSLATED = new Set(["label", "hint", "constraint_message", "required_message", "guidance_hint", "image", "audio", "video"]);

function parseRequired(v: string | undefined): boolean | string | undefined {
  if (v === undefined) return undefined;
  const t = v.trim().toLowerCase();
  if (t === "true" || t === "yes" || t === "true()") return true;
  if (t === "false" || t === "no" || t === "false()" || t === "") return false;
  return v;
}

/** Normalises XLSForm type spellings to KoBo's: `begin group` -> `begin_group`, `select one` -> `select_one`. */
function normaliseType(raw: string): { type: string; listName: string | null; file: string | null } {
  const t = raw.trim().replace(/\s+/g, " ");
  const m = /^(begin|end)[ _](group|repeat)$/i.exec(t);
  if (m) return { type: `${(m[1] as string).toLowerCase()}_${(m[2] as string).toLowerCase()}`, listName: null, file: null };
  const parts = t.split(" ");
  let type = (parts[0] as string).toLowerCase();
  let rest = parts.slice(1);
  if (type === "select" && rest.length) {
    // `select one liste`, `select multiple liste`, `select one_from_file f.csv`
    type = `select_${(rest[0] as string).toLowerCase()}`;
    rest = rest.slice(1);
  }
  if (type === "select_one_from_file" || type === "select_multiple_from_file" || type === "select_one_external") {
    return { type, listName: null, file: rest[0] ?? null };
  }
  if (type === "select_one" || type === "select_multiple" || type === "rank") {
    // `or_other` is an XLSForm shortcut; KoBo keeps the list name only.
    const listName = rest.filter((x) => x.toLowerCase() !== "or_other")[0] ?? null;
    return { type, listName, file: null };
  }
  return { type, listName: null, file: null };
}

/** Attached file read by a `search('file', ...)` appearance (external choice list). */
export function externalListSource(appearance: string | undefined): string | null {
  if (!appearance) return null;
  const m = /search\(\s*['"]([^'"]+)['"]/i.exec(appearance);
  return m ? (m[1] as string) : null;
}

/**
 * Reads an XLSForm workbook. Throws `XlsformError` on a file that is not an XLSForm (missing `survey` sheet or
 * columns, no `id_string` in `settings`); content problems that KoBo would tolerate are returned as warnings.
 */
export async function parseXlsform(file: Buffer | Uint8Array): Promise<ParsedXlsform> {
  const workbook = new ExcelJS.Workbook();
  try {
    // exceljs types its input with its own Buffer alias; the bytes are the same.
    await workbook.xlsx.load(file as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  } catch {
    throw new XlsformError("invalid_file", "The file is not a readable .xlsx workbook");
  }
  const sheet = (name: string) => workbook.worksheets.find((w) => w.name.trim().toLowerCase() === name);
  const survey = readSheet(sheet("survey"));
  if (!survey) throw new XlsformError("missing_sheet", "The workbook has no 'survey' sheet");
  const lower = survey.header.map((h) => h.toLowerCase());
  if (!lower.includes("type") || !lower.includes("name")) throw new XlsformError("missing_column", "The 'survey' sheet needs 'type' and 'name' columns");
  const choices = readSheet(sheet("choices")) ?? { header: [], rows: [] };
  const settings = readSheet(sheet("settings")) ?? { header: [], rows: [] };
  const warnings: string[] = [];

  // ---- settings
  const settingsRow: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(settings.rows[0] ?? {})) settingsRow[k.trim()] = v;
  const idString = String(settingsRow.id_string ?? settingsRow.form_id ?? "").trim();
  if (!idString) throw new XlsformError("missing_id_string", "The 'settings' sheet has no 'id_string'");
  if (!ID_STRING_RE.test(idString)) throw new XlsformError("missing_id_string", "The 'id_string' may only contain letters, digits, '_' and '-' (64 characters at most)");
  const version = settingsRow.version !== undefined ? String(settingsRow.version) : null;
  const title = settingsRow.form_title !== undefined ? String(settingsRow.form_title) : null;
  const defaultLanguage = settingsRow.default_language !== undefined ? String(settingsRow.default_language) : null;

  // ---- languages: every `::language` suffix of the translated columns, default language first
  const found: string[] = [];
  let plainLabel = false;
  for (const h of [...survey.header, ...choices.header]) {
    const { base, language } = splitHeader(h);
    if (!TRANSLATED.has(base)) continue;
    if (language === null) plainLabel = plainLabel || base === "label";
    else if (!found.includes(language)) found.push(language);
  }
  const languages = defaultLanguage && found.includes(defaultLanguage) ? [defaultLanguage, ...found.filter((l) => l !== defaultLanguage)] : found;
  if (defaultLanguage && found.length && !found.includes(defaultLanguage)) warnings.push(`default_language '${defaultLanguage}' has no label column`);
  // KoBo represents an untranslated form as `translations: [null]`.
  const translations: (string | null)[] = languages.length ? [...languages] : [null];
  if (plainLabel && languages.length) warnings.push("Both translated (label::language) and plain 'label' columns exist: plain labels count for the default language");

  const translated = (row: Record<string, string>, base: string): string | (string | null)[] | undefined => {
    if (!languages.length) {
      const v = row[base] ?? Object.entries(row).find(([k]) => splitHeader(k).base === base)?.[1];
      return v === undefined ? undefined : [v];
    }
    const values: (string | null)[] = languages.map(() => null);
    let any = false;
    for (const [k, v] of Object.entries(row)) {
      const { base: b, language } = splitHeader(k);
      if (b !== base) continue;
      const idx = language === null ? 0 : languages.indexOf(language);
      if (idx < 0) continue;
      values[idx] = v;
      any = true;
    }
    return any ? values : undefined;
  };

  // ---- survey
  const rows: KoboRow[] = [];
  const stack: string[] = [];
  const questionsByList = new Map<string, string[]>();
  const externalByList = new Map<string, string>();
  const typeKey = survey.header.find((h) => h.toLowerCase() === "type") as string;
  const nameKey = survey.header.find((h) => h.toLowerCase() === "name") as string;
  for (const r of survey.rows) {
    const rawType = r[typeKey];
    if (!rawType) continue;
    const { type, listName, file } = normaliseType(rawType);
    const name = r[nameKey]?.trim() || undefined;
    const row: KoboRow = { type };
    if (name) row.name = name;
    if (listName) row.select_from_list_name = listName;
    if (file) row.file = file;
    for (const [k, v] of Object.entries(r)) {
      const { base } = splitHeader(k);
      if (k === typeKey || k === nameKey) continue;
      if (TRANSLATED.has(base)) continue; // filled below as arrays aligned with `translations`
      if (base === "required") row.required = parseRequired(v);
      else row[base] = v;
    }
    for (const base of TRANSLATED) {
      const t = translated(r, base);
      if (t !== undefined) row[base] = t;
    }
    if (type === "end_group" || type === "end_repeat") stack.pop();
    else {
      const path = [...stack, name ?? ""].filter(Boolean).join("/");
      if (type === "begin_group" || type === "begin_repeat") stack.push(name ?? "");
      if (listName) {
        questionsByList.set(listName, [...(questionsByList.get(listName) ?? []), path]);
        const source = externalListSource(typeof row.appearance === "string" ? row.appearance : undefined);
        if (source) externalByList.set(listName, source);
      }
    }
    rows.push(row);
  }
  const rowCount = rows.filter((r) => r.name && !/^end_/.test(r.type)).length;
  if (!rowCount) throw new XlsformError("empty_survey", "The 'survey' sheet defines no question");
  if (stack.length) warnings.push(`${stack.length} group(s) never closed (missing end_group): ${stack.join(", ")}`);

  // ---- choices
  const choiceRows: KoboChoice[] = [];
  const listKey = choices.header.find((h) => h.toLowerCase() === "list_name" || h.toLowerCase() === "list name");
  const choiceNameKey = choices.header.find((h) => h.toLowerCase() === "name");
  if (choices.rows.length && (!listKey || !choiceNameKey)) warnings.push("The 'choices' sheet needs 'list_name' and 'name' columns: choices ignored");
  else if (listKey && choiceNameKey) {
    for (const r of choices.rows) {
      const list = r[listKey]?.trim();
      const cname = r[choiceNameKey]?.trim();
      if (!list || cname === undefined || cname === "") continue;
      const c: KoboChoice = { list_name: list, name: cname };
      for (const [k, v] of Object.entries(r)) {
        if (k === listKey || k === choiceNameKey) continue;
        const { base } = splitHeader(k);
        if (TRANSLATED.has(base)) continue;
        c[base] = v;
      }
      for (const base of TRANSLATED) {
        const t = translated(r, base);
        if (t !== undefined) c[base] = t;
      }
      choiceRows.push(c);
    }
  }

  // ---- lists to complete from KoBo
  const countByList = new Map<string, number>();
  for (const c of choiceRows) countByList.set(c.list_name, (countByList.get(c.list_name) ?? 0) + 1);
  const choiceListIssues: ChoiceListIssue[] = [];
  for (const [listName, questions] of questionsByList) {
    const n = countByList.get(listName) ?? 0;
    const external = externalByList.get(listName);
    if (external) choiceListIssues.push({ listName, reason: "external", source: external, questions });
    else if (n === 0) choiceListIssues.push({ listName, reason: "missing", questions });
    else if (n === 1) {
      const only = choiceRows.find((c) => c.list_name === listName)!;
      // A single value, especially one equal to the list name, is a stand-in for a list maintained elsewhere.
      if (only.name === listName || questions.length > 1) choiceListIssues.push({ listName, reason: "placeholder", questions });
    }
  }

  const content: KoboContent = { survey: rows, choices: choiceRows, settings: settingsRow, translations };
  return { content, idString, version, title, defaultLanguage, languages, choiceListIssues, warnings, rowCount };
}
