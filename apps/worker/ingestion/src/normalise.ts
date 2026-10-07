import type { NormalisationConfig } from "@mdp/shared";
import { normaliseKey } from "./text";

/**
 * Normalisation of the three dimensions shared by every questionnaire (SRS 5.1): time, place and subject.
 * Pure functions: the lookup of administrative units lives in geo.ts. Which question holds what comes from the
 * per-form configuration (forms.normalisation); when absent, conventional question names are tried.
 */

export const NORMALISATION_VERSION = 1;
export const DEFAULT_TIMEZONE = "Indian/Antananarivo";

export type Payload = Record<string, unknown>;

/** Resolves a question path in a flat KoBo payload ("group/question"); falls back to a unique suffix match. */
export function getValue(payload: Payload, path: string | undefined): unknown {
  if (!path) return undefined;
  if (path in payload) return payload[path];
  const suffix = `/${path.split("/").at(-1)}`;
  const keys = Object.keys(payload).filter((k) => k === path.split("/").at(-1) || k.endsWith(suffix));
  return keys.length === 1 ? payload[keys[0] as string] : undefined;
}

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

function findGeopointKey(payload: Payload): string | undefined {
  return findByNames(payload, ["gps", "geopoint", "location", "coordinates"]);
}

/** Key identifying an unresolved place in the quarantine; labels differing only by case, accent or punctuation share it. */
export function locationKey(input: PlaceInput): string | null {
  const p = input.parts;
  const chain = [p.region, p.district, p.commune, p.label].filter((x): x is string => !!x).map(normaliseKey).filter(Boolean);
  if (chain.length) return chain.join(">");
  if (input.point) return `point:${input.point.latitude.toFixed(3)},${input.point.longitude.toFixed(3)}`;
  return null;
}

export function displayLabel(input: PlaceInput): string | null {
  const p = input.parts;
  const chain = [p.region, p.district, p.commune, p.label].filter((x): x is string => !!x);
  if (chain.length) return chain.join(" / ");
  if (input.point) return `${input.point.latitude.toFixed(4)}, ${input.point.longitude.toFixed(4)}`;
  return null;
}

// ---- Subject --------------------------------------------------------------------------------------------------

export interface NormalisedSubject {
  kind: string;
  count: number | null;
  attributes: Record<string, string>;
  flags: string[];
}

/** Aggregate description of who was interviewed or counted: a kind, a head count and a few categorical attributes. */
export function normaliseSubject(payload: Payload, cfg: NormalisationConfig["subject"] | undefined): NormalisedSubject {
  const kind = cfg?.kind ?? "individual";
  const flags: string[] = [];
  let count: number | null = kind === "individual" ? 1 : null;
  if (cfg?.countField) {
    const raw = getValue(payload, cfg.countField);
    const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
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
  return { kind, count, attributes, flags };
}
