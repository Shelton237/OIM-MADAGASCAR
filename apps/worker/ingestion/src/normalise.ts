import type { NormalisationConfig } from "@mdp/shared";
import { normaliseKey } from "./text";

/**
 * Normalisation of the three dimensions shared by every questionnaire (SRS 5.1): time, place and subject.
 * Pure functions: the lookup of administrative units lives in geo.ts. Which question holds what comes from the
 * per-form configuration (forms.normalisation); when absent, conventional question names are tried.
 */

/** 2: quality metrics (delay, completeness, duplicate signature, rule flags; ADR-0019). */
export const NORMALISATION_VERSION = 2;
export const DEFAULT_TIMEZONE = "Indian/Antananarivo";

export type Payload = Record<string, unknown>;

/**
 * Resolves a question path in a flat KoBo payload ("group/question"); falls back to a unique suffix match among the
 * top-level keys. Questions inside a repeat group are never read implicitly: the path must use one of the functions
 * `count(<repeat path>)`, `first(<path>)` or `sum(<path>)` (see readRepeat).
 */
export function getValue(payload: Payload, path: string | undefined): unknown {
  if (!path) return undefined;
  const fn = REPEAT_FN_RE.exec(path.trim());
  if (fn) {
    const args = (fn[2] as string).split(",").map((a) => a.trim()).filter(Boolean);
    // `sum(a, b, ...)`: the numeric answers of several questions (top-level or inside repeats) added together.
    if (fn[1] === "sum" && args.length > 1) {
      const numbers = args.map((a) => toNumber(readRepeat(payload, "sum", a))).filter((n): n is number => n !== null);
      return numbers.length ? numbers.reduce((a, b) => a + b, 0) : undefined;
    }
    return readRepeat(payload, fn[1] as RepeatFn, args[0] ?? "");
  }
  if (path in payload) return payload[path];
  const suffix = `/${path.split("/").at(-1)}`;
  const keys = Object.keys(payload).filter((k) => k === path.split("/").at(-1) || k.endsWith(suffix));
  return keys.length === 1 ? payload[keys[0] as string] : undefined;
}

// ---- Repeat groups --------------------------------------------------------------------------------------------

type RepeatFn = "count" | "first" | "sum";
const REPEAT_FN_RE = /^(count|first|sum)\(\s*([^()]+?)\s*\)$/;

const isRecord = (v: unknown): v is Payload => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Every value of `path` found in `container`, descending into repeat groups. KoBo stores a repeat as an array under the
 * repeat path, whose items use full paths as keys ("menage/age"); items keyed by the relative name ("age") are accepted
 * too. Nested repeats are flattened.
 */
function collectValues(container: Payload, path: string): unknown[] {
  if (path in container) return [container[path]];
  const segments = path.split("/");
  for (let i = segments.length - 1; i >= 1; i--) {
    const prefix = segments.slice(0, i).join("/");
    const items = container[prefix];
    if (!Array.isArray(items)) continue;
    const rest = segments.slice(i).join("/");
    return items.filter(isRecord).flatMap((item) => (path in item || !(rest in item) ? collectValues(item, path) : collectValues(item, rest)));
  }
  return [];
}

function toNumber(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * Explicit reading of a repeat group: `count` = number of items (0 when the repeat is absent), `first` = value in the
 * first item that has it, `sum` = sum of the numeric values (undefined when none is numeric).
 */
export function readRepeat(payload: Payload, fn: RepeatFn, path: string): unknown {
  if (fn === "count") {
    const found = collectValues(payload, path);
    return found.reduce<number>((n, v) => n + (Array.isArray(v) ? v.length : 0), 0);
  }
  const values = collectValues(payload, path).filter((v) => v !== undefined && v !== null && v !== "");
  if (fn === "first") return values[0];
  const numbers = values.map(toNumber).filter((n): n is number => n !== null);
  return numbers.length ? numbers.reduce((a, b) => a + b, 0) : undefined;
}

// ---- Personal data exclusion (R-NF-15) ---------------------------------------------------------------------------

/** True when a payload key is one of the excluded question paths: same path, or a path ending with the entry. */
export function isExcludedKey(key: string, excluded: readonly string[]): boolean {
  return excluded.some((e) => key === e || key.endsWith(`/${e}`));
}

function stripValue(value: unknown, excluded: readonly string[]): unknown {
  if (Array.isArray(value)) return value.map((v) => stripValue(v, excluded));
  if (!isRecord(value)) return value;
  const out: Payload = {};
  for (const [k, v] of Object.entries(value)) {
    if (isExcludedKey(k, excluded)) continue;
    out[k] = stripValue(v, excluded);
  }
  return out;
}

/**
 * Copy of a KoBo payload without the excluded questions, at any depth (groups are flat keys, repeat items are nested
 * objects). Attachment references of an excluded question (`_attachments[].question_xpath`) are dropped as well.
 * Returns the payload itself when nothing is excluded.
 */
export function stripExcludedFields(payload: Payload, excluded: readonly string[]): Payload {
  const list = excluded.map((e) => e.trim()).filter(Boolean);
  if (!list.length) return payload;
  const out = stripValue(payload, list) as Payload;
  if (Array.isArray(out._attachments)) {
    out._attachments = out._attachments.filter((a) => {
      const xpath = isRecord(a) && typeof a.question_xpath === "string" ? a.question_xpath : null;
      return !xpath || !isExcludedKey(xpath, list);
    });
  }
  return out;
}

/** Excluded question paths of a form configuration; read leniently so that an otherwise invalid configuration still protects. */
export function excludedFieldsOf(normalisation: unknown): string[] {
  const raw = isRecord(normalisation) ? normalisation.excludeFields : undefined;
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()) : [];
}

/** `geopointPrecision` of a form configuration (decimals kept on coordinates), read leniently; null when not set. */
export function geopointPrecisionOf(normalisation: unknown): number | null {
  const raw = isRecord(normalisation) ? normalisation.geopointPrecision : undefined;
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= 6 ? raw : null;
}

// ---- Coordinate coarsening (R-NF-15) -------------------------------------------------------------------------------

/** KoBo geopoint answer: "lat lon [alt [accuracy]]" with decimal coordinates. */
const GEOPOINT_TEXT_RE = /^\s*-?\d{1,2}(?:\.\d+)?\s+-?\d{1,3}(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?){0,2}\s*$/;

function roundTo(n: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

function roundGeopointValue(value: unknown, decimals: number): unknown {
  if (typeof value === "string" && GEOPOINT_TEXT_RE.test(value)) {
    const parts = value.trim().split(/\s+/);
    const lat = Number(parts[0]);
    const lon = Number(parts[1]);
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return value;
    // Altitude and accuracy are kept as they are: they do not locate anyone.
    return [roundTo(lat, decimals), roundTo(lon, decimals), ...parts.slice(2)].join(" ");
  }
  if (Array.isArray(value) && value.length >= 2 && value.slice(0, 2).every((v) => typeof v === "number" && Number.isFinite(v))) {
    const [lat, lon] = value as number[];
    if (Math.abs(lat!) > 90 || Math.abs(lon!) > 180) return value;
    return [roundTo(lat!, decimals), roundTo(lon!, decimals), ...value.slice(2)];
  }
  return value;
}

function coarsenValue(value: unknown, decimals: number, geopointKeys: readonly string[]): unknown {
  if (Array.isArray(value)) return value.map((v) => coarsenValue(v, decimals, geopointKeys));
  if (!isRecord(value)) return value;
  const out: Payload = {};
  for (const [k, v] of Object.entries(value)) {
    const named = geopointKeys.some((g) => k === g || k.endsWith(`/${g}`)) || k === "_geolocation";
    out[k] = named ? roundGeopointValue(v, decimals) : coarsenValue(v, decimals, geopointKeys);
  }
  return out;
}

/**
 * Copy of a payload whose coordinates are rounded to `decimals` (3 = about 100 m): the configured geopoint question
 * (full path or bare name, at any depth including repeat items) and KoBo's `_geolocation`. Values that do not look like
 * coordinates are left untouched. Returns the payload itself when `decimals` is null.
 */
export function roundGeopoints(payload: Payload, decimals: number | null, geopointFields: readonly string[]): Payload {
  if (decimals === null) return payload;
  const keys = geopointFields.map((f) => f.trim()).filter(Boolean);
  return coarsenValue(payload, decimals, keys) as Payload;
}

/** Geopoint questions of a form configuration: the configured field, plus the conventional names tried by extractPlace. */
export function geopointFieldsOf(normalisation: unknown): string[] {
  const place = isRecord(normalisation) && isRecord(normalisation.place) ? normalisation.place : {};
  const configured = typeof place.geopointField === "string" ? [place.geopointField] : [];
  return [...configured, ...GEOPOINT_NAMES];
}

/**
 * The minimisation a form's configuration prescribes before anything is stored (R-NF-15, ADR-0011, ADR-0027): excluded
 * questions removed, coordinates coarsened. One function so that the webhook inbox, the ingestion and the reprocessing
 * apply exactly the same rule; idempotent, so applying it again on an already minimised payload changes nothing.
 * Identity and KoBo system keys (`_uuid`, `_id`, `meta/*`, `_submission_time`, `__version__`, `_validation_status`...)
 * are kept whatever the exclusion list says: they are what the version match, the supersession, the reconciliation
 * and the reprocessing need, and none of them names a person.
 */
export function minimiseForStorage(payload: Payload, normalisation: unknown): Payload {
  const excluded = excludedFieldsOf(normalisation);
  const stripped = stripExcludedFields(payload, excluded);
  const out = roundGeopoints(stripped, geopointPrecisionOf(normalisation), geopointFieldsOf(normalisation));
  if (out === payload) return payload;
  for (const key of KOBO_SYSTEM_KEYS) if (key in payload && !(key in out)) out[key] = payload[key];
  return out;
}

/** Top-level KoBo keys that identify a submission or its lifecycle; never dropped by an exclusion list. */
export const KOBO_SYSTEM_KEYS: readonly string[] = [
  "_id", "_uuid", "_submission_time", "_xform_id_string", "_validation_status", "_last_edited", "__version__", "_version_",
  "formhub/uuid", "meta/instanceID", "meta/deprecatedID", "meta/rootUuid",
];

function findByNames(payload: Payload, names: string[]): string | undefined {
  for (const key of Object.keys(payload)) {
    if (key.startsWith("_")) continue;
    const last = key.split("/").at(-1)?.toLowerCase();
    if (last && names.includes(last)) return key;
  }
  return undefined;
}

function asText(v: unknown): string | undefined {
  if (typeof v === "string") return v.trim() || undefined;
  if (typeof v === "number") return String(v);
  return undefined;
}

// ---- Time -----------------------------------------------------------------------------------------------------

function tzOffsetMs(utcMs: number, timeZone: string): number {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p = Object.fromEntries(f.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** Instant for a wall-clock time in a zone. */
function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, timeZone: string): Date {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let ms = guess - tzOffsetMs(guess, timeZone);
  ms = guess - tzOffsetMs(ms, timeZone);
  return new Date(ms);
}

function localDate(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

export function parseTemporal(value: unknown, timeZone: string): { at: Date; date: string } | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(v);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, off] = m;
  let at: Date;
  if (off) {
    at = new Date(v.includes("T") ? v : v.replace(" ", "T"));
    if (Number.isNaN(at.getTime())) return null;
  } else {
    at = zonedToUtc(Number(y), Number(mo), Number(d), Number(h ?? 0), Number(mi ?? 0), Number(s ?? 0), timeZone);
  }
  if (Number.isNaN(at.getTime())) return null;
  // A date-only answer is the date itself, whatever the zone.
  const date = h === undefined ? `${y}-${mo}-${d}` : localDate(at, timeZone);
  return { at, date };
}

export interface NormalisedTime {
  at: Date | null;
  date: string | null;
  flags: string[];
}

export function normaliseTime(payload: Payload, cfg: NormalisationConfig["time"] | undefined, submittedAt: Date, now: Date = new Date()): NormalisedTime {
  const tz = cfg?.timezone || DEFAULT_TIMEZONE;
  const flags: string[] = [];
  const candidates: { field: string; configured: boolean }[] = [];
  if (cfg?.field) candidates.push({ field: cfg.field, configured: true });
  for (const f of ["end", "start", "today"]) candidates.push({ field: f, configured: false });
  let used: { at: Date; date: string } | null = null;
  for (const c of candidates) {
    const parsed = parseTemporal(getValue(payload, c.field), tz);
    if (parsed) {
      used = parsed;
      if (!c.configured && cfg?.field) flags.push("event_time_fallback");
      break;
    }
    if (c.configured) flags.push("event_time_invalid");
  }
  if (!used) {
    flags.push("event_time_from_submission");
    used = { at: submittedAt, date: localDate(submittedAt, tz) };
  }
  if (used.at.getTime() > now.getTime() + 24 * 3600_000) flags.push("event_time_future");
  if (used.at.getUTCFullYear() < 2000) flags.push("event_time_implausible");
  return { at: used.at, date: used.date, flags };
}

// ---- Place ----------------------------------------------------------------------------------------------------

export interface PlaceParts {
  region?: string;
  district?: string;
  commune?: string;
  /** One label that may name a unit of any level. */
  label?: string;
}
export interface PlaceInput {
  parts: PlaceParts;
  point: { latitude: number; longitude: number } | null;
  site: string | null;
}

export type ChoiceLabeller = (path: string, value: string) => string[];

function placeText(payload: Payload, path: string | undefined, labeller: ChoiceLabeller | undefined): string | undefined {
  if (!path) return undefined;
  const v = asText(getValue(payload, path));
  if (!v) return undefined;
  // For select questions the stored value is the choice name; its label is what people recognise ("Ambovombe Androy").
  const labels = labeller?.(path, v) ?? [];
  return labels[0] ?? v;
}

function parseGeopoint(v: unknown): { latitude: number; longitude: number } | null {
  let lat: number;
  let lon: number;
  if (typeof v === "string") {
    const p = v.trim().split(/\s+/).map(Number);
    if (p.length < 2) return null;
    [lat, lon] = [p[0] as number, p[1] as number];
  } else if (Array.isArray(v) && v.length >= 2) {
    [lat, lon] = [Number(v[0]), Number(v[1])];
  } else return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { latitude: lat, longitude: lon };
}

export function extractPlace(payload: Payload, cfg: NormalisationConfig["place"] | undefined, labeller?: ChoiceLabeller): PlaceInput {
  const c = cfg ?? {};
  const region = c.regionField ?? findByNames(payload, ["region", "adm1", "region_name"]);
  const district = c.districtField ?? findByNames(payload, ["district", "adm2", "district_name"]);
  const commune = c.communeField ?? findByNames(payload, ["commune", "adm3", "commune_name"]);
  const parts: PlaceParts = {};
  const r = placeText(payload, region, labeller);
  const d = placeText(payload, district, labeller);
  const co = placeText(payload, commune, labeller);
  const l = placeText(payload, c.labelField, labeller);
  if (r) parts.region = r;
  if (d) parts.district = d;
  if (co) parts.commune = co;
  if (l) parts.label = l;
  let point = c.geopointField ? parseGeopoint(getValue(payload, c.geopointField)) : null;
  if (!point) {
    const gp = findGeopointKey(payload);
    point = gp ? parseGeopoint(payload[gp]) : null;
  }
  if (!point) point = parseGeopoint(payload._geolocation);
  const siteKey = c.siteField ?? findByNames(payload, ["site", "site_code", "point_id", "site_id"]);
  return { parts, point, site: placeText(payload, siteKey, labeller) ?? null };
}

/** Conventional names of a GPS question, tried when no geopoint field is configured. */
export const GEOPOINT_NAMES: readonly string[] = ["gps", "geopoint", "location", "coordinates"];

function findGeopointKey(payload: Payload): string | undefined {
  return findByNames(payload, [...GEOPOINT_NAMES]);
}

/**
 * Key identifying an unresolved place in the quarantine; labels differing only by case, accent or punctuation share it.
 * A monitoring site code is the key only when it is the sole place information (no label, no point).
 */
export function locationKey(input: PlaceInput): string | null {
  const p = input.parts;
  const chain = [p.region, p.district, p.commune, p.label].filter((x): x is string => !!x).map(normaliseKey).filter(Boolean);
  if (chain.length) return chain.join(">");
  if (input.point) return `point:${input.point.latitude.toFixed(3)},${input.point.longitude.toFixed(3)}`;
  const site = input.site ? normaliseKey(input.site) : "";
  return site ? `site:${site}` : null;
}

export function displayLabel(input: PlaceInput): string | null {
  const p = input.parts;
  const chain = [p.region, p.district, p.commune, p.label].filter((x): x is string => !!x);
  if (chain.length) return chain.join(" / ");
  if (input.point) return `${input.point.latitude.toFixed(4)}, ${input.point.longitude.toFixed(4)}`;
  return input.site?.trim() ? `site ${input.site.trim()}` : null;
}

// ---- Subject --------------------------------------------------------------------------------------------------

export interface NormalisedSubject {
  kind: string;
  count: number | null;
  attributes: Record<string, string>;
  /** Head counts per dimension and category (configured `subject.breakdowns`); empty when none is configured. */
  breakdowns: Record<string, Record<string, number>>;
  flags: string[];
}

/** Key under which the breakdowns are stored next to the attributes in `submissions.subject`. */
export const SUBJECT_BREAKDOWNS_KEY = "_breakdowns";

/** `submissions.subject` JSON: the attributes, plus `_breakdowns` when any breakdown was computed. */
export function subjectJson(subject: Pick<NormalisedSubject, "attributes" | "breakdowns">): Record<string, unknown> {
  const out: Record<string, unknown> = { ...subject.attributes };
  if (Object.keys(subject.breakdowns).length) out[SUBJECT_BREAKDOWNS_KEY] = subject.breakdowns;
  return out;
}

type SubjectConfig = Partial<NormalisationConfig["subject"]>;

/** Aggregate description of who was interviewed or counted: a kind, a head count and a few categorical attributes. */
export function normaliseSubject(payload: Payload, cfg: SubjectConfig | undefined): NormalisedSubject {
  const kind = cfg?.kind ?? "individual";
  const flags: string[] = [];
  let count: number | null = kind === "individual" ? 1 : null;
  if (cfg?.countField) {
    const raw = getValue(payload, cfg.countField);
    const n = toNumber(raw) ?? NaN;
    if (Number.isInteger(n) && n >= 0 && n <= 10_000_000) count = n;
    else {
      flags.push("subject_count_invalid");
      count = null;
    }
  }
  const attributes: Record<string, string> = {};
  for (const [attr, path] of Object.entries(cfg?.attributes ?? {})) {
    const v = asText(getValue(payload, path));
    if (v) attributes[attr] = v.slice(0, 100);
  }
  const breakdowns: Record<string, Record<string, number>> = {};
  for (const [dimension, categories] of Object.entries(cfg?.breakdowns ?? {})) {
    const values: Record<string, number> = {};
    for (const [category, path] of Object.entries(categories)) {
      const n = toNumber(getValue(payload, path));
      if (n !== null && n >= 0 && n <= 10_000_000) values[category] = n;
    }
    if (Object.keys(values).length) breakdowns[dimension] = values;
  }
  return { kind, count, attributes, breakdowns, flags };
}
