/**
 * Synthetic demonstration data set (pure functions, no database access).
 *
 * Everything here is FICTIONAL. The daily series reuse the generator of the design mock-up (docx/mdp-v2.html) so that the
 * totals reproduce its figures: 34,546 observed travellers (24,006 entries, 10,540 exits), 2,709 interviews, four
 * monitoring points in Mahajanga and Round 1 from 2 March to 2 June 2026. Generation is deterministic (seeded).
 */
import { createHash } from "node:crypto";
import { HEALTH_QUESTIONS, type Question } from "./questions";

// ------------------------------------------------------------------------------------------------ calendar

export const DAYS = 93;
const D0 = Date.UTC(2026, 2, 2);
export const ROUND_START = "2026-03-02";
export const ROUND_END = "2026-06-02";
/** Offset of the project time zone (Indian/Antananarivo has no daylight saving time). */
const TZ_HOURS = 3;

export function dayIso(i: number): string {
  return new Date(D0 + i * 86_400_000).toISOString().slice(0, 10);
}

// -------------------------------------------------------------------------------------------- primitives

/** Same small PRNG as the design mock-up. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(list: readonly T[], rand: () => number): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}

/** Integer apportionment of `total` by the largest remainder method; the result sums to `total`. */
export function largestRemainder(weights: readonly number[], total: number): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (w * total) / sum);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = exact.map((v, i) => ({ i, f: v - Math.floor(v) })).sort((x, y) => y.f - x.f || x.i - y.i);
  for (const o of order) {
    if (left <= 0) break;
    out[o.i] = (out[o.i] as number) + 1;
    left--;
  }
  return out;
}

/**
 * Integer matrix with the given row and column totals, shaped like `prior` (iterative proportional fitting, then
 * rounding that keeps both margins). Zero cells of the prior stay (almost) empty.
 */
export function allocate(rows: readonly number[], cols: readonly number[], prior: readonly (readonly number[])[]): number[][] {
  const total = rows.reduce((a, b) => a + b, 0);
  if (total !== cols.reduce((a, b) => a + b, 0)) throw new Error("allocate: row and column totals differ");
  const m = prior.map((r) => r.map((v) => (v > 0 ? v : 1e-9)));
  for (let it = 0; it < 400; it++) {
    for (let j = 0; j < cols.length; j++) {
      const s = m.reduce((a, r) => a + (r[j] as number), 0);
      for (const r of m) r[j] = ((r[j] as number) * (cols[j] as number)) / s;
    }
    for (let i = 0; i < rows.length; i++) {
      const r = m[i] as number[];
      const s = r.reduce((a, b) => a + b, 0);
      for (let j = 0; j < r.length; j++) r[j] = ((r[j] as number) * (rows[i] as number)) / s;
    }
  }
  const out = m.map((r) => r.map(Math.floor));
  const rowLeft = rows.map((t, i) => t - (out[i] as number[]).reduce((a, b) => a + b, 0));
  const colLeft = cols.map((t, j) => t - out.reduce((a, r) => a + (r[j] as number), 0));
  for (;;) {
    let best: { i: number; j: number; f: number } | null = null;
    for (let i = 0; i < rows.length; i++) {
      if ((rowLeft[i] as number) <= 0) continue;
      for (let j = 0; j < cols.length; j++) {
        if ((colLeft[j] as number) <= 0) continue;
        const v = (m[i] as number[])[j] as number;
        const f = v - Math.floor(v);
        if (!best || f > best.f) best = { i, j, f };
      }
    }
    if (!best) break;
    const row = out[best.i] as number[];
    row[best.j] = (row[best.j] as number) + 1;
    rowLeft[best.i] = (rowLeft[best.i] as number) - 1;
    colLeft[best.j] = (colLeft[best.j] as number) - 1;
  }
  if (rowLeft.some((x) => x !== 0) || colLeft.some((x) => x !== 0)) throw new Error("allocate: margins could not be matched");
  return out;
}

/** Stable identifier derived from a name and a number (idempotent re-runs, no random ids). */
export function demoUuid(namespace: string, n: number): string {
  const h = createHash("sha1").update(`mdp-demo:${namespace}:${n}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function normaliseKey(label: string): string {
  return label
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** `MG-<NAME IN UPPER CASE WITHOUT ACCENTS>`, e.g. MG-BOENY, MG-AMORON-I-MANIA. */
export function unitCode(name: string): string {
  return `MG-${name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")}`;
}

// ------------------------------------------------------------------------------------------------ geography

/** The 22 regions of the mock-up (list REG). */
export const REGION_NAMES = [
  "Diana",
  "Sava",
  "Analanjirofo",
  "Sofia",
  "Boeny",
  "Melaky",
  "Betsiboka",
  "Alaotra-Mangoro",
  "Analamanga",
  "Atsinanana",
  "Bongolava",
  "Itasy",
  "Vakinankaratra",
  "Menabe",
  "Amoron'i Mania",
  "Vatovavy",
  "Haute Matsiatra",
  "Atsimo-Atsinanana",
  "Ihorombe",
  "Atsimo-Andrefana",
  "Anosy",
  "Androy",
] as const;

/** Pseudo region without geometry that carries the flows from and to other countries ("Autres pays" in the mock-up). */
export const ABROAD_NAME = "Autres pays";

export interface PlaceSpec {
  name: string;
  code: string;
  level: "region" | "district";
  parent: string | null;
}

export const DISTRICT_SPECS: { name: string; region: string }[] = [
  { name: "Mahajanga I", region: "Boeny" },
  { name: "Mahajanga II", region: "Boeny" },
  { name: "Marovoay", region: "Boeny" },
  { name: "Mitsinjo", region: "Boeny" },
  { name: "Soalala", region: "Boeny" },
  { name: "Ambato-Boeny", region: "Boeny" },
  { name: "Antananarivo Renivohitra", region: "Analamanga" },
  { name: "Antsiranana I", region: "Diana" },
  { name: "Nosy Be", region: "Diana" },
];

export const PLACES: PlaceSpec[] = [
  ...REGION_NAMES.map((name) => ({ name, code: unitCode(name), level: "region" as const, parent: null })),
  { name: ABROAD_NAME, code: unitCode(ABROAD_NAME), level: "region", parent: null },
  ...DISTRICT_SPECS.map((d) => ({ name: d.name, code: unitCode(d.name), level: "district" as const, parent: unitCode(d.region) })),
];

const place = (name: string): PlaceSpec => {
  const p = PLACES.find((x) => x.name === name);
  if (!p) throw new Error(`Unknown place ${name}`);
  return p;
};

export const MAHAJANGA_I = place("Mahajanga I");

// ------------------------------------------------------------------------------------------------- sites

export type Group = "boeny" | "analamanga" | "diana" | "melaky" | "other_regions" | "other_countries";
export const GROUPS: readonly Group[] = ["boeny", "analamanga", "diana", "melaky", "other_regions", "other_countries"];

/** Origin of the 24,006 entries (published national shares 55 / 30 / 7 / 3 / 3 / 2 %). */
export const ORIGIN_TARGETS: Record<Group, number> = { boeny: 13203, analamanga: 7202, diana: 1681, melaky: 721, other_regions: 719, other_countries: 480 };

/** Transport group of the national profile (published shares 45 / 35 / 11 / 9 %). */
export type Transport = "bus" | "boat" | "plane" | "moto";
export const TRANSPORTS: readonly Transport[] = ["bus", "boat", "plane", "moto"];

/** Detailed means of transport asked at the monitoring points; each belongs to one group. */
export type TransportMode = "plane" | "taxi_brousse" | "car" | "ferry" | "sailboat" | "moto" | "bus";
export const TRANSPORT_MODES: readonly TransportMode[] = ["plane", "taxi_brousse", "car", "ferry", "sailboat", "moto", "bus"];
export const TRANSPORT_GROUP_OF: Record<TransportMode, Transport> = {
  plane: "plane",
  taxi_brousse: "bus",
  car: "bus",
  ferry: "boat",
  sailboat: "boat",
  moto: "moto",
  bus: "bus",
};

/** Regions (with Sofia singled out) of the origin and destination tables of the monitoring points. */
export type RegionKey = "analamanga" | "boeny" | "diana" | "melaky" | "sofia" | "other_regions" | "other_countries";
export const REGION_KEYS: readonly RegionKey[] = ["analamanga", "boeny", "diana", "melaky", "sofia", "other_regions", "other_countries"];

/** Interviews by sex and age band; `other` collects the ages outside the two published bands. */
export interface ProfileCounts {
  f15: number;
  m15: number;
  f30: number;
  m30: number;
  fo: number;
  mo: number;
}

export interface SiteSpec {
  key: string;
  code: string;
  name: string;
  fullName: string;
  lon: number;
  lat: number;
  entries: number;
  exits: number;
  /** Interviews of the site (FMS). */
  interviews: number;
  /** Prior shape of the origin of entries / destination of exits (relative weights, groups of the dashboard). */
  orig: Partial<Record<Group, number>>;
  dest: Partial<Record<Group, number>>;
  /** Exact interview counts by detailed transport mode (the group totals give the published 45 / 35 / 11 / 9 %). */
  transport: Partial<Record<TransportMode, number>>;
  /** Exact interview counts by sex and age band. */
  profile: ProfileCounts;
  /** Interviews that gave a region of origin / destination (counts of the "Origine / Destination des flux" tables). */
  originAnswers: Partial<Record<RegionKey, number>>;
  destAnswers: Partial<Record<RegionKey, number>>;
  /** Data of the monitoring point page (settings.analytics.sitePages.sites). */
  page: {
    description: { fr: string; en: string };
    schedule: { fr: string; en: string };
    enumerators: number;
    supervisors: number;
    /** Declared average of individuals observed per day (reference of the monitoring protocol). */
    dailyAverageObserved: number;
    /** Map symbol of the point (airport, port, bus station). */
    symbol: "airport" | "port" | "bus";
  };
  spikes: [number, number][];
  seed: number;
}

const SCHEDULE = { fr: "Quotidienne, 8 h - 17 h", en: "Daily, 8 am - 5 pm" };

export const SITE_SPECS: SiteSpec[] = [
  {
    key: "air",
    code: "DEMO-MGJ-AEROPORT",
    name: "Aéroport",
    fullName: "Aéroport Philbert Tsiranana",
    lon: 46.43,
    lat: -15.67,
    entries: 3959,
    exits: 2905,
    interviews: 290,
    orig: { analamanga: 51, boeny: 70, other_regions: 1, other_countries: 31 },
    dest: { analamanga: 39, boeny: 86, other_countries: 28 },
    transport: { plane: 290 },
    profile: { f15: 12, m15: 12, f30: 99, m30: 165, fo: 2, mo: 0 },
    originAnswers: { analamanga: 51, boeny: 70, sofia: 1, other_countries: 31 },
    destAnswers: { analamanga: 39, boeny: 86, other_countries: 28 },
    page: {
      description: {
        fr: "Observe les flux aériens quittant Mahajanga vers Mayotte puis les pays européens. Un enquêteur et un superviseur.",
        en: "Observes the air flows leaving Mahajanga for Mayotte and then European countries. One enumerator and one supervisor.",
      },
      schedule: SCHEDULE,
      enumerators: 1,
      supervisors: 1,
      dailyAverageObserved: 124,
      symbol: "airport",
    },
    spikes: [[14, 2.4], [20, 1.2], [30, 1.6], [44, 1.3]],
    seed: 1000,
  },
  {
    key: "ara",
    code: "DEMO-MGJ-ARANTA",
    name: "Parcage Aranta",
    fullName: "Parcage Aranta",
    lon: 46.345,
    lat: -15.715,
    entries: 11247,
    exits: 2948,
    interviews: 1213,
    orig: { analamanga: 463, boeny: 180, diana: 128, other_regions: 46 },
    dest: { analamanga: 109, boeny: 639, diana: 41, other_regions: 27, other_countries: 2 },
    transport: { taxi_brousse: 1201, car: 12 },
    profile: { f15: 55, m15: 55, f30: 129, m30: 103, fo: 367, mo: 504 },
    originAnswers: { analamanga: 463, boeny: 180, diana: 128, other_regions: 46 },
    destAnswers: { analamanga: 109, boeny: 639, diana: 41, other_regions: 27, other_countries: 2 },
    page: {
      description: {
        fr: "Gare routière des taxis-brousse : flux terrestres partant ou arrivant à Mahajanga. Trois enquêteurs.",
        en: "Bush-taxi station: land flows leaving or arriving in Mahajanga. Three enumerators.",
      },
      schedule: SCHEDULE,
      enumerators: 3,
      supervisors: 0,
      dailyAverageObserved: 218,
      symbol: "bus",
    },
    spikes: [[14, 1.6], [49, 1.5], [70, 1.8], [77, 1.6]],
    seed: 1077,
  },
  {
    key: "port",
    code: "DEMO-MGJ-PORTBE",
    name: "Port Be",
    fullName: "Port international (Port Be)",
    lon: 46.31,
    lat: -15.72,
    entries: 8157,
    exits: 4649,
    interviews: 1098,
    orig: { boeny: 684, melaky: 21, other_countries: 6 },
    dest: { boeny: 708, melaky: 1, other_countries: 2 },
    transport: { ferry: 556, sailboat: 309, moto: 226, bus: 7 },
    profile: { f15: 83, m15: 107, f30: 365, m30: 536, fo: 7, mo: 0 },
    originAnswers: { boeny: 684, melaky: 21, other_countries: 6 },
    destAnswers: { boeny: 708, melaky: 1, other_countries: 2 },
    page: {
      description: {
        fr: "Flux maritimes quittant Mahajanga vers les Comores puis les pays européens. Deux enquêteurs.",
        en: "Sea flows leaving Mahajanga for the Comoros and then European countries. Two enumerators.",
      },
      schedule: SCHEDULE,
      enumerators: 2,
      supervisors: 0,
      dailyAverageObserved: 197,
      symbol: "port",
    },
    spikes: [[9, 3.2], [42, 1.6], [63, 1.4]],
    seed: 1154,
  },
  {
    key: "quai",
    code: "DEMO-MGJ-QUAIORANGE",
    name: "Quai Orange",
    fullName: "Quai Orange",
    lon: 46.32,
    lat: -15.74,
    entries: 643,
    exits: 38,
    interviews: 100,
    orig: { analamanga: 2, boeny: 23, melaky: 28, other_regions: 1, other_countries: 1 },
    dest: { boeny: 54, melaky: 1 },
    transport: { sailboat: 76, ferry: 16, plane: 4, moto: 2, bus: 2 },
    profile: { f15: 20, m15: 23, f30: 8, m30: 11, fo: 2, mo: 36 },
    originAnswers: { analamanga: 2, boeny: 23, melaky: 28, sofia: 1, other_countries: 1 },
    destAnswers: { boeny: 54, melaky: 1 },
    page: {
      description: {
        fr: "Flux maritimes vers Katsepy (district de Mitsinjo) puis Soalala. Enquêteurs partagés avec le port.",
        en: "Sea flows to Katsepy (Mitsinjo district) and then Soalala. Enumerators shared with the port.",
      },
      schedule: SCHEDULE,
      enumerators: 0,
      supervisors: 0,
      dailyAverageObserved: 38,
      symbol: "port",
    },
    spikes: [[24, 1.9], [56, 2.3]],
    seed: 1231,
  },
];

/** Interviews held outside the four points (mobile team): their place of interview is not resolved yet. */
export const UNASSIGNED = {
  interviews: 8,
  transport: { taxi_brousse: 8 } as Partial<Record<TransportMode, number>>,
  profile: { f15: 0, m15: 0, f30: 0, m30: 0, fo: 8, mo: 0 } as ProfileCounts,
  /** Days of the round on which they were collected. */
  days: [12, 25, 33, 41, 50, 58, 66, 77],
};

export const TOTALS = { observed: 34546, entries: 24006, exits: 10540, interviews: 2709, women: 1157 };

/** Daily entries and exits per site, reconstructed by the mock-up generator (exact totals). */
export function mockSeries(): { entries: number[][]; exits: number[][] } {
  const entries: number[][] = [];
  const exits: number[][] = [];
  for (const s of SITE_SPECS) {
    const r = rng(s.seed);
    const e: number[] = [];
    const x: number[] = [];
    for (let d = 0; d < DAYS; d++) {
      const w = d % 7 === 6 ? 0.55 : d % 7 === 5 ? 0.8 : 1;
      let spike = 1;
      for (const sp of s.spikes) {
        const dd = Math.abs(d - sp[0]);
        if (dd < 3) spike += (sp[1] - 1) * (1 - dd / 3);
      }
      e.push(w * spike * (0.7 + r() * 0.6));
      x.push(w * (0.7 + r() * 0.6) * (1 + (spike - 1) * 0.3));
    }
    const se = e.reduce((a, b) => a + b, 0);
    const sx = x.reduce((a, b) => a + b, 0);
    const ei = e.map((v) => Math.round((v * s.entries) / se));
    const xi = x.map((v) => Math.round((v * s.exits) / sx));
    ei[DAYS - 1] = (ei[DAYS - 1] as number) + s.entries - ei.reduce((a, b) => a + b, 0);
    xi[DAYS - 1] = (xi[DAYS - 1] as number) + s.exits - xi.reduce((a, b) => a + b, 0);
    entries.push(ei);
    exits.push(xi);
  }
  return { entries, exits };
}

// ----------------------------------------------------------------------------------------------- records

export type FormKind = "fmr" | "fms" | "sup";

export interface DemoRecord {
  form: FormKind;
  /** Index among all records (stable identifier source). */
  seq: number;
  day: number;
  hour: number;
  minute: number;
  /** Null for interviews held outside the four points. */
  siteCode: string | null;
  /** Code of the place the record is located at; null when the location is unresolved. */
  placeCode: string | null;
  locationLabel: string | null;
  locationStatus: "resolved" | "quarantined";
  payload: Record<string, unknown>;
  flags: string[];
  delayHours: number;
  /** Share of required answers (0..1), stored in submissions.completeness (ADR-0019). */
  completeness?: number;
  /** Record a suspected duplicate repeats, stored in submissions.duplicate_of. */
  duplicateOfSeq?: number | null;
}

export const UNRESOLVED_LABELS: { label: string; count: number }[] = [
  { label: "Ambovombe Androy", count: 5 },
  { label: "Antsirananna", count: 3 },
  { label: "Katsepy", count: 3 },
];

const BOENY_DISTRICTS: [string, number][] = [
  ["Mahajanga I", 52],
  ["Mitsinjo", 18],
  ["Marovoay", 12],
  ["Mahajanga II", 8],
  ["Soalala", 6],
  ["Ambato-Boeny", 4],
];
const OTHER_REGIONS: [string, number][] = [
  ["Sofia", 36],
  ["Atsinanana", 25],
  ["Betsiboka", 17],
  ["Vakinankaratra", 14],
  ["Alaotra-Mangoro", 8],
];

function weighted<T>(items: readonly [T, number][], rand: () => number): T {
  const total = items.reduce((a, b) => a + b[1], 0);
  let x = rand() * total;
  for (const [v, w] of items) {
    x -= w;
    if (x < 0) return v;
  }
  return (items[items.length - 1] as [T, number])[0];
}

/** The place of a flow group (origin of an entry, destination of an exit). */
function placeOfGroup(g: Group, rand: () => number): PlaceSpec {
  switch (g) {
    case "boeny":
      return place(weighted(BOENY_DISTRICTS, rand));
    case "analamanga":
      return place("Antananarivo Renivohitra");
    case "diana":
      return place(weighted([["Antsiranana I", 60], ["Nosy Be", 40]] as [string, number][], rand));
    case "melaky":
      return place("Melaky");
    case "other_regions":
      return place(weighted(OTHER_REGIONS, rand));
    case "other_countries":
      return place(ABROAD_NAME);
  }
}

const SUB_TIME = (ms: number) => new Date(ms).toISOString().slice(0, 19);

function localStamp(day: number, hour: number, minute: number): string {
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  return `${dayIso(day)}T${hh}:${mm}:00+0${TZ_HOURS}:00`;
}

/** UTC instant of the observation. */
export function observedAtMs(r: Pick<DemoRecord, "day" | "hour" | "minute">): number {
  return D0 + r.day * 86_400_000 + (r.hour - TZ_HOURS) * 3_600_000 + r.minute * 60_000;
}
export function submittedAtMs(r: DemoRecord): number {
  return observedAtMs(r) + Math.round(r.delayHours * 3_600_000);
}

export const QUALITY = { completeness: 0.978, timeliness: 0.912, duplicates: 14, unresolved: 11 };

/** Lots (datasets): one per week of Round 1, states from published (oldest) to provisional (latest). */
export const WEEKS = Math.ceil(DAYS / 7);
export type LotState = "published" | "validated" | "under_review" | "provisional";
export function lotState(week: number): LotState {
  if (week <= 7) return "published";
  if (week <= 9) return "validated";
  if (week <= 11) return "under_review";
  return "provisional";
}

export interface DemoData {
  records: DemoRecord[];
  counts: { fmr: number; fms: number; sup: number };
  /** Daily series, exposed for alerts. */
  series: { entries: number[][]; exits: number[][] };
}

export function buildDemoData(): DemoData {
  const series = mockSeries();
  const records: DemoRecord[] = [];
  const push = (r: Omit<DemoRecord, "seq" | "flags" | "delayHours">) => {
    records.push({ ...r, seq: records.length, flags: [], delayHours: 1 });
  };
  const siteIndex = new Map(SITE_SPECS.map((s, i) => [s.key, i]));

  // ---- FMR: one record per observed traveller
  const originMatrix = allocate(
    SITE_SPECS.map((s) => s.entries),
    GROUPS.map((g) => ORIGIN_TARGETS[g]),
    SITE_SPECS.map((s) => GROUPS.map((g) => s.orig[g] ?? 0)),
  );
  const queues = new Map<string, { list: Group[]; at: number }>();
  SITE_SPECS.forEach((s, i) => {
    const list: Group[] = [];
    GROUPS.forEach((g, j) => {
      for (let k = 0; k < (originMatrix[i] as number[])[j]!; k++) list.push(g);
    });
    queues.set(`${s.key}|entry`, { list: shuffle(list, rng(2000 + i)), at: 0 });
    const dest = largestRemainder(GROUPS.map((g) => s.dest[g] ?? 0), s.exits);
    const dl: Group[] = [];
    GROUPS.forEach((g, j) => {
      for (let k = 0; k < (dest[j] as number); k++) dl.push(g);
    });
    queues.set(`${s.key}|exit`, { list: shuffle(dl, rng(2100 + i)), at: 0 });
  });
  const rFmr = rng(31);
  for (let d = 0; d < DAYS; d++) {
    for (const s of SITE_SPECS) {
      const i = siteIndex.get(s.key) as number;
      for (const dir of ["entry", "exit"] as const) {
        const n = ((dir === "entry" ? series.entries : series.exits)[i] as number[])[d] as number;
        const q = queues.get(`${s.key}|${dir}`) as { list: Group[]; at: number };
        for (let k = 0; k < n; k++) {
          const g = q.list[q.at++] as Group;
          const p = placeOfGroup(g, rFmr);
          const hour = 8 + Math.floor(rFmr() * 9);
          const minute = Math.floor(rFmr() * 60);
          push({
            form: "fmr",
            day: d,
            hour,
            minute,
            siteCode: s.code,
            placeCode: p.code,
            locationLabel: p.name,
            locationStatus: "resolved",
            payload: {
              direction: dir,
              site: s.code,
              ...(dir === "entry" ? { origin_group: g } : { destination_group: g }),
              place_label: p.name,
              observed_at: localStamp(d, hour, minute),
            },
          });
        }
      }
    }
  }
  const nFmr = records.length;

  // ---- FMS: individual interviews
  const N = TOTALS.interviews;
  // Rows: the four points, then the interviews held outside them.
  const rowsN = [...SITE_SPECS.map((s) => s.interviews), UNASSIGNED.interviews];
  const dirMatrix = allocate(rowsN, [1882, 827], [...SITE_SPECS.map((s) => [s.entries, s.exits]), [1, 1]]);
  const rFms = rng(77);
  interface Draft {
    site: number;
    day: number;
    k: number;
  }
  const drafts: Draft[] = [];
  SITE_SPECS.forEach((_s, i) => {
    const weights = Array.from({ length: DAYS }, (_, d) => ((series.entries[i] as number[])[d] as number) + ((series.exits[i] as number[])[d] as number));
    const total = weights.reduce((a, b) => a + b, 0);
    const per = largestRemainder(weights.map((w) => w / total), SITE_SPECS[i]!.interviews);
    per.forEach((c, d) => {
      for (let k = 0; k < c; k++) drafts.push({ site: i, day: d, k });
    });
  });
  UNASSIGNED.days.forEach((day, k) => drafts.push({ site: SITE_SPECS.length, day, k }));
  drafts.sort((a, b) => a.day - b.day || a.site - b.site || a.k - b.k);
  const expand = <K extends string>(counts: Partial<Record<K, number>>, keys: readonly K[]): K[] => keys.flatMap((k) => Array<K>(counts[k] ?? 0).fill(k));
  const profileList = (p: ProfileCounts): string[] => [
    ...Array<string>(p.f15).fill("female|15_30"),
    ...Array<string>(p.m15).fill("male|15_30"),
    ...Array<string>(p.f30).fill("female|30_plus"),
    ...Array<string>(p.m30).fill("male|30_plus"),
    ...Array<string>(p.fo).fill("female|other"),
    ...Array<string>(p.mo).fill("male|other"),
  ];
  interface Queue<T> {
    list: T[];
    at: number;
  }
  const queue = <T>(list: T[], seed: number): Queue<T> => ({ list: shuffle(list, rng(seed)), at: 0 });
  const everyone = [...SITE_SPECS.map((s) => ({ n: s.interviews, transport: s.transport, profile: s.profile, orig: s.originAnswers, dest: s.destAnswers })), { n: UNASSIGNED.interviews, transport: UNASSIGNED.transport, profile: UNASSIGNED.profile, orig: {}, dest: {} }];
  const dirQ = everyone.map((_s, i) =>
    queue([...Array<string>((dirMatrix[i] as number[])[0] as number).fill("entry"), ...Array<string>((dirMatrix[i] as number[])[1] as number).fill("exit")], 3000 + i),
  );
  const trQ = everyone.map((s, i) => queue(expand(s.transport, TRANSPORT_MODES), 3100 + i));
  const saQ = everyone.map((s, i) => queue(profileList(s.profile), 3200 + i));
  // Only some of the interviewees give a region of origin / destination (exact counts of the tables).
  const regionQ = (counts: Partial<Record<RegionKey, number>>, n: number, seed: number): Queue<RegionKey | null> => {
    const given = expand(counts, REGION_KEYS);
    return queue<RegionKey | null>([...given, ...Array<null>(n - given.length).fill(null)], seed);
  };
  const origQ = everyone.map((s, i) => regionQ(s.orig, s.n, 3300 + i));
  const destQ = everyone.map((s, i) => regionQ(s.dest, s.n, 3400 + i));
  for (const [i, s] of everyone.entries()) {
    const check = [trQ[i], saQ[i], origQ[i], destQ[i]].map((q) => (q as Queue<unknown>).list.length);
    if (check.some((n) => n !== s.n)) throw new Error(`Interview counts of site ${i} do not add up to ${s.n}: ${check.join(", ")}`);
  }
  // Health answers: every point (and the interviews outside the points) answers with the shares of the mock-up, so that the
  // survey screen shows the same percentages for "all points" and for each point.
  const answers = new Map<string, Queue<string | null>[]>();
  HEALTH_QUESTIONS.forEach((q, i) => answers.set(q.key, everyone.map((s, j) => queue(answerList(q, s.n, rng(500 + i * 10 + j)), 5000 + i * 10 + j))));
  drafts.forEach((dr) => {
    const s = SITE_SPECS[dr.site];
    const hour = 8 + Math.floor(rFms() * 9);
    const minute = Math.floor(rFms() * 60);
    const next = <T>(q: Queue<T>[]): T => {
      const x = q[dr.site] as Queue<T>;
      return x.list[x.at++] as T;
    };
    const [sex, band] = next(saQ).split("|") as [string, string];
    const mode = next(trQ);
    const origin = next(origQ);
    const destination = next(destQ);
    const payload: Record<string, unknown> = {
      ...(s ? { site: s.code } : {}),
      direction: next(dirQ),
      sex,
      age_band: band,
      ...(band === "other" ? {} : { age_sex: `${sex}_${band}` }),
      transport_mode: mode,
      transport_group: TRANSPORT_GROUP_OF[mode],
      ...(origin ? { origin_region: origin } : {}),
      ...(destination ? { destination_region: destination } : {}),
      place_label: MAHAJANGA_I.name,
      observed_at: localStamp(dr.day, hour, minute),
    };
    for (const q of HEALTH_QUESTIONS) {
      const answer = next(answers.get(q.key) as Queue<string | null>[]);
      if (answer !== null) payload[q.key] = answer;
    }
    push({ form: "fms", day: dr.day, hour, minute, siteCode: s?.code ?? null, placeCode: MAHAJANGA_I.code, locationLabel: MAHAJANGA_I.name, locationStatus: "resolved", payload });
  });

  // ---- SUP: supervision journal (opening of the four points, two alerts)
  for (const s of SITE_SPECS) {
    push({
      form: "sup",
      day: 0,
      hour: 7,
      minute: 30,
      siteCode: s.code,
      placeCode: MAHAJANGA_I.code,
      locationLabel: MAHAJANGA_I.name,
      locationStatus: "resolved",
      payload: { record_type: "site_opening", site: s.code, observed_at: localStamp(0, 7, 30) },
    });
  }
  const alerts = demoAlerts(series);
  for (const a of alerts) {
    push({
      form: "sup",
      day: a.signalDay,
      hour: 9,
      minute: 0,
      siteCode: a.siteCode,
      placeCode: MAHAJANGA_I.code,
      locationLabel: MAHAJANGA_I.name,
      locationStatus: "resolved",
      payload: { record_type: "alert", alert_status: "open", severity: a.severity, site: a.siteCode, observed_at: localStamp(a.signalDay, 9, 0) },
    });
  }

  // ---- quality flags (published figures: completeness 97.8 %, timeliness 91.2 %, 14 duplicates, 11 unresolved places)
  const total = records.length;
  const usable = records.map((r, i) => (r.form === "sup" ? -1 : i)).filter((i) => i >= 0);
  const nIncomplete = Math.round(total * (1 - QUALITY.completeness));
  const nLate = Math.round(total * (1 - QUALITY.timeliness));
  const incomplete = new Set(shuffle(usable, rng(901)).slice(0, nIncomplete));
  const late = new Set(shuffle(usable, rng(902)).slice(0, nLate));
  const fmsIdx = usable.filter((i) => (records[i] as DemoRecord).form === "fms");
  // Interviews outside the points carry the labels that cannot be resolved; Katsepy (the destination of the Quai Orange boats) is a label of that point.
  const outside = fmsIdx.filter((i) => (records[i] as DemoRecord).siteCode === null);
  const quai = shuffle(
    fmsIdx.filter((i) => (records[i] as DemoRecord).siteCode === SITE_SPECS[3]!.code),
    rng(903),
  );
  const labels = UNRESOLVED_LABELS.filter((u) => u.label !== "Katsepy").flatMap((u) => Array<string>(u.count).fill(u.label));
  const katsepy = UNRESOLVED_LABELS.find((u) => u.label === "Katsepy") as { label: string; count: number };
  const unresolved = [...outside, ...quai.slice(0, katsepy.count)];
  labels.push(...Array<string>(katsepy.count).fill(katsepy.label));
  if (unresolved.length !== QUALITY.unresolved || labels.length !== QUALITY.unresolved) throw new Error("Unresolved places do not add up");
  const duplicates = new Set(shuffle(fmsIdx.filter((i) => !unresolved.includes(i)), rng(905)).slice(0, QUALITY.duplicates));
  const rq = rng(904);
  unresolved.forEach((idx, k) => {
    const r = records[idx] as DemoRecord;
    r.placeCode = null;
    r.locationLabel = labels[k] as string;
    r.locationStatus = "quarantined";
    r.payload.place_label = labels[k];
  });
  const unresolvedSet = new Set(unresolved);
  records.forEach((r, i) => {
    r.delayHours = late.has(i) ? Math.round((24.5 + rq() * 70) * 100) / 100 : Math.round((0.3 + rq() * 22.7) * 100) / 100;
    r.payload.delay_hours = r.delayHours;
    r.payload.data_complete = incomplete.has(i) ? "no" : "yes";
    r.payload.duplicate_suspected = duplicates.has(i) ? "yes" : "no";
    // The same figures in the quality columns (ADR-0019), which the indicators read: 4 of 5 required answers for an
    // incomplete record; for a suspected duplicate, the interview listed just before it is the "original".
    r.completeness = incomplete.has(i) ? 0.8 : 1;
    if (duplicates.has(i)) {
      const k = fmsIdx.indexOf(i);
      r.duplicateOfSeq = fmsIdx[k > 0 ? k - 1 : k + 1] ?? null;
    }
    r.payload.location_unresolved = unresolvedSet.has(i) ? "yes" : "no";
    if (duplicates.has(i)) r.flags.push("duplicate_suspected");
    if (unresolvedSet.has(i)) r.flags.push("location_unresolved");
    if (incomplete.has(i)) r.flags.push("incomplete");
    // KoBo-like envelope
    r.payload._id = 100000 + i;
    r.payload._uuid = demoUuid("kobo", i);
    r.payload._submission_time = SUB_TIME(submittedAtMs(r));
    r.payload.__version__ = "vDEMO1";
  });

  return { records, counts: { fmr: nFmr, fms: N, sup: records.length - nFmr - N }, series };
}

/**
 * Counts that print the target percentages: each `round(count / n * 100)` equals its target, the sum does not exceed `n`.
 * Below 50 respondents the percentages cannot be printed exactly: the counts then follow the largest remainder method.
 */
export function fitCounts(targets: readonly number[], n: number, capped = true): number[] {
  if (n < 50) return largestRemainder(targets, n);
  const ok = (c: number, t: number) => Math.round((c / n) * 100) === t;
  const counts = targets.map((t) => {
    const c0 = Math.round((t * n) / 100);
    for (const d of [0, -1, 1, -2, 2]) if (c0 + d >= 0 && ok(c0 + d, t)) return c0 + d;
    throw new Error(`fitCounts: ${t} % cannot be printed with ${n} respondents`);
  });
  let over = capped ? counts.reduce((a, b) => a + b, 0) - n : 0;
  for (let guard = 0; over > 0 && guard < 100; guard++) {
    // Lower the count that is furthest above its target while it still prints the target.
    let best = -1;
    let bestGap = -Infinity;
    counts.forEach((c, i) => {
      const gap = c - ((targets[i] as number) * n) / 100;
      if (c > 0 && ok(c - 1, targets[i] as number) && gap > bestGap) {
        best = i;
        bestGap = gap;
      }
    });
    if (best < 0) throw new Error("fitCounts: counts cannot be brought under the number of respondents");
    counts[best] = (counts[best] as number) - 1;
    over--;
  }
  return counts;
}

/**
 * Answers of one question for the `n` respondents of a point, `null` for no answer. Single choice: the shares sum to the
 * share of respondents who answered (the mock-up prints 96 to 100 %); multiple choice: respondents give several answers.
 */
function answerList(q: Question, n: number, rand: () => number): (string | null)[] {
  if (q.type === "yesno") {
    const [yes] = fitCounts([q.yesShare as number], n);
    return shuffle([...Array<string>(yes as number).fill("yes"), ...Array<string>(n - (yes as number)).fill("no")], rand);
  }
  const choices = q.choices as { key: string; weight: number }[];
  const counts = fitCounts(choices.map((c) => c.weight), n, q.type !== "multiple");
  if (q.type === "multiple") {
    // The answers are laid around a ring of respondents: everyone answers at least once when the shares add up to 100 % or more.
    const sets: string[][] = Array.from({ length: n }, () => []);
    let at = 0;
    choices.forEach((c, i) => {
      for (let k = 0; k < (counts[i] as number); k++) (sets[at++ % n] as string[]).push(c.key);
    });
    return shuffle(sets.map((x) => (x.length ? x.join(" ") : null)), rand);
  }
  const list: (string | null)[] = [];
  choices.forEach((c, i) => {
    for (let k = 0; k < (counts[i] as number); k++) list.push(c.key);
  });
  while (list.length < n) list.push(null);
  return shuffle(list, rand);
}

// ------------------------------------------------------------------------------------------------ alerts

export interface DemoAlertSpec {
  /** Threshold the alert belongs to (index in demo thresholds). */
  rule: "relative" | "absolute";
  severity: "warning" | "critical";
  siteCode: string;
  siteName: string;
  value: number;
  baseline: number | null;
  changePct: number | null;
  windowStartDay: number;
  windowEndDay: number;
  signalDay: number;
  /** Absolute threshold value suggested for the rule. */
  limit?: number;
}

const sum = (a: number[], from: number, to: number) => a.slice(from, to + 1).reduce((x, y) => x + y, 0);

/**
 * The two open alerts of the capture, derived from the synthetic series so that they are consistent with their
 * rules: the sharpest 7-day rise of entries at the airport (relative rule) and the highest daily entries at Port Be.
 */
export function demoAlerts(series: { entries: number[][]; exits: number[][] }): DemoAlertSpec[] {
  const air = series.entries[0] as number[];
  let best = { end: 20, pct: -Infinity, cur: 0, prev: 0 };
  for (let end = 13; end <= 40; end++) {
    const cur = sum(air, end - 6, end);
    const prev = sum(air, end - 13, end - 7);
    const pct = prev > 0 ? ((cur - prev) / prev) * 100 : -Infinity;
    if (pct > best.pct) best = { end, pct, cur, prev };
  }
  const port = series.entries[2] as number[];
  const peakDay = port.indexOf(Math.max(...port));
  const peak = port[peakDay] as number;
  return [
    {
      rule: "relative",
      severity: "critical",
      siteCode: SITE_SPECS[0]!.code,
      siteName: SITE_SPECS[0]!.name,
      value: best.cur,
      baseline: best.prev,
      changePct: Math.round(best.pct * 10) / 10,
      windowStartDay: best.end - 6,
      windowEndDay: best.end,
      signalDay: best.end,
    },
    {
      rule: "absolute",
      severity: "warning",
      siteCode: SITE_SPECS[2]!.code,
      siteName: SITE_SPECS[2]!.name,
      value: peak,
      baseline: null,
      changePct: null,
      windowStartDay: peakDay,
      windowEndDay: peakDay,
      signalDay: peakDay,
      limit: Math.floor((peak * 0.85) / 50) * 50,
    },
  ];
}

// ---------------------------------------------------------------------------------------------- summary

/** Figures expected from the aggregates (used by the tests and printed by the seed). */
export function expectedFigures(data: DemoData) {
  const fmr = data.records.filter((r) => r.form === "fmr");
  const fms = data.records.filter((r) => r.form === "fms");
  return {
    observed: fmr.length,
    entries: fmr.filter((r) => r.payload.direction === "entry").length,
    exits: fmr.filter((r) => r.payload.direction === "exit").length,
    interviews: fms.length,
    women: fms.filter((r) => r.payload.sex === "female").length,
    records: data.records.length,
  };
}
