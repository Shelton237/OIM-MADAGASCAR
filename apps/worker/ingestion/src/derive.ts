import type { KoboChoice, KoboContent, KoboRow } from "./kobo";

/** Field definitions derived from a KoBo form content (R-KB-2): questions, types, labels, choices, groups, repeats. */

export type FieldKind = "question" | "group" | "repeat";
export type DataType =
  | "text"
  | "integer"
  | "decimal"
  | "date"
  | "datetime"
  | "time"
  | "select_one"
  | "select_multiple"
  | "geopoint"
  | "geotrace"
  | "geoshape"
  | "file"
  | "boolean"
  | "note"
  | "calculate"
  | "group"
  | "repeat";

export interface DerivedField {
  path: string;
  name: string;
  kind: FieldKind;
  type: string;
  dataType: DataType;
  label: Record<string, string>;
  required: boolean;
  /** The question or one of its groups has a `relevant` condition: it may be legitimately skipped (not stored). */
  conditional: boolean;
  choiceList: string | null;
  parentPath: string | null;
  repeatPath: string | null;
  position: number;
}
export interface DerivedChoice {
  listName: string;
  name: string;
  label: Record<string, string>;
  position: number;
}
export interface DerivedSchema {
  fields: DerivedField[];
  choices: DerivedChoice[];
}

const DATA_TYPES: Record<string, DataType> = {
  text: "text",
  integer: "integer",
  decimal: "decimal",
  range: "decimal",
  date: "date",
  datetime: "datetime",
  today: "date",
  start: "datetime",
  end: "datetime",
  time: "time",
  select_one: "select_one",
  select_one_from_file: "select_one",
  select_multiple: "select_multiple",
  select_multiple_from_file: "select_multiple",
  rank: "select_multiple",
  geopoint: "geopoint",
  geotrace: "geotrace",
  geoshape: "geoshape",
  image: "file",
  audio: "file",
  video: "file",
  file: "file",
  "background-audio": "file",
  barcode: "text",
  acknowledge: "boolean",
  note: "note",
  calculate: "calculate",
  hidden: "text",
  deviceid: "text",
  username: "text",
  phonenumber: "text",
  subscriberid: "text",
  simserial: "text",
  audit: "file",
  xml_external: "text",
};

function languageCode(translation: string | null | undefined, index: number): string {
  if (!translation) return index === 0 ? "default" : `lang${index}`;
  const m = /\(([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)?)\)\s*$/.exec(translation);
  return m?.[1] ? m[1] : translation;
}

function labels(raw: string | (string | null)[] | undefined, translations: (string | null)[] | undefined): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw === "string") return { default: raw };
  const out: Record<string, string> = {};
  raw.forEach((value, i) => {
    if (value) out[languageCode(translations?.[i], i)] = value;
  });
  return out;
}

function isRequired(v: boolean | string | undefined): boolean {
  return v === true || (typeof v === "string" && v.toLowerCase() === "true");
}

interface Frame {
  name: string;
  path: string;
  repeat: boolean;
  conditional: boolean;
}

function hasRelevant(row: KoboRow): boolean {
  const v = row.relevant;
  return typeof v === "string" ? v.trim() !== "" : Array.isArray(v) ? v.some((x) => typeof x === "string" && x.trim() !== "") : false;
}

export function deriveSchema(content: KoboContent | null | undefined): DerivedSchema {
  const survey: KoboRow[] = content?.survey ?? [];
  const choicesRaw: KoboChoice[] = content?.choices ?? [];
  const translations = content?.translations;
  const fields: DerivedField[] = [];
  const stack: Frame[] = [];
  const seen = new Set<string>();

  for (const row of survey) {
    const rawType = String(row.type ?? "").trim();
    if (!rawType) continue;
    if (rawType.startsWith("end_") || rawType === "end") {
      stack.pop();
      continue;
    }
    const name = (row.name ?? row.$autoname ?? "").toString();
    if (rawType.startsWith("begin_")) {
      const conditional = hasRelevant(row) || (stack.at(-1)?.conditional ?? false);
      if (!name) {
        stack.push({ name: "", path: stack.at(-1)?.path ?? "", repeat: false, conditional });
        continue;
      }
      const parent = stack.at(-1);
      const path = `${parent?.path ? `${parent.path}/` : ""}${name}`;
      const repeat = rawType === "begin_repeat";
      const repeatPath = repeat ? path : (stack.findLast((f) => f.repeat)?.path ?? null);
      if (!seen.has(path)) {
        seen.add(path);
        fields.push({
          path,
          name,
          kind: repeat ? "repeat" : "group",
          type: rawType.replace(/^begin_/, ""),
          dataType: repeat ? "repeat" : "group",
          label: labels(row.label, translations),
          required: false,
          conditional,
          choiceList: null,
          parentPath: parent?.path || null,
          repeatPath: repeat ? (stack.findLast((f) => f.repeat)?.path ?? null) : repeatPath,
          position: fields.length,
        });
      }
      stack.push({ name, path, repeat, conditional });
      continue;
    }
    if (!name) continue;
    const parts = rawType.split(/\s+/);
    const type = parts[0] as string;
    const choiceList = row.select_from_list_name ?? parts[1] ?? null;
    const parent = stack.at(-1);
    const path = `${parent?.path ? `${parent.path}/` : ""}${name}`;
    if (seen.has(path)) continue;
    seen.add(path);
    fields.push({
      path,
      name,
      kind: "question",
      type,
      dataType: DATA_TYPES[type] ?? "text",
      label: labels(row.label, translations),
      required: isRequired(row.required),
      conditional: hasRelevant(row) || (parent?.conditional ?? false),
      choiceList: type.startsWith("select_") || type === "rank" ? choiceList : null,
      parentPath: parent?.path || null,
      repeatPath: stack.findLast((f) => f.repeat)?.path ?? null,
      position: fields.length,
    });
  }

  const choices: DerivedChoice[] = [];
  const seenChoice = new Set<string>();
  for (const c of choicesRaw) {
    if (!c.list_name || c.name === undefined || c.name === null) continue;
    const k = `${c.list_name}\u0000${c.name}`;
    if (seenChoice.has(k)) continue;
    seenChoice.add(k);
    choices.push({ listName: c.list_name, name: String(c.name), label: labels(c.label, translations), position: choices.length });
  }
  return { fields, choices };
}

export interface SchemaChanges {
  added: string[];
  removed: string[];
  typeChanged: { path: string; from: string; to: string }[];
  choiceListsChanged: string[];
}

/** Summary of what changed between two versions; stored with the new version (R-KB-4). */
export function diffSchemas(prev: DerivedSchema, next: DerivedSchema): SchemaChanges {
  const before = new Map(prev.fields.map((f) => [f.path, f]));
  const after = new Map(next.fields.map((f) => [f.path, f]));
  const typeChanged: SchemaChanges["typeChanged"] = [];
  for (const [path, f] of after) {
    const old = before.get(path);
    if (old && old.dataType !== f.dataType) typeChanged.push({ path, from: old.dataType, to: f.dataType });
  }
  const lists = (s: DerivedSchema) => {
    const m = new Map<string, string>();
    for (const c of s.choices) m.set(c.listName, `${m.get(c.listName) ?? ""}|${c.name}`);
    return m;
  };
  const a = lists(prev);
  const b = lists(next);
  const choiceListsChanged = [...new Set([...a.keys(), ...b.keys()])].filter((l) => a.get(l) !== b.get(l));
  return {
    added: [...after.keys()].filter((p) => !before.has(p)),
    removed: [...before.keys()].filter((p) => !after.has(p)),
    typeChanged,
    choiceListsChanged,
  };
}
