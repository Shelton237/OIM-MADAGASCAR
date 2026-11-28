/**
 * Configuration of the demonstration project: form schemas, indicators, thresholds and the default dashboard.
 * Indicators, thresholds and dashboards are DATA (same JSON the administration screens write); nothing here is engine code.
 */
import type { FeWidget, IndicatorDefinition } from "@mdp/shared";
import { ABROAD_NAME, GROUPS, REGION_KEYS, ROUND_END, ROUND_START, SITE_SPECS, TRANSPORT_MODES, unitCode } from "./dataset";
import { CHOICE_EN, HEALTH_QUESTIONS } from "./questions";

export const DEMO_PROJECT_CODE = "mpox-demo";
export const DEMO_PROJECT_NAME = "Surveillance Mpox - points d'entrée (démo)";
export const DEMO_DESCRIPTION =
  "PROJET DE DÉMONSTRATION. Toutes les données sont fictives (jeu synthétique reconstitué à partir de la maquette) et ne représentent aucune personne ni aucune observation réelle.";

export const FORM_KEYS = { fmr: "demo_fmr", fms: "demo_fms", sup: "demo_sup" } as const;
export const FORM_NAMES = {
  fmr: "FMR - Registre des flux (démo)",
  fms: "FMS - Enquête individuelle (démo)",
  sup: "SUP - Journal de supervision (démo)",
} as const;

type Text = { fr: string; en: string };

// ----------------------------------------------------------------------------------------------- choices

export const CHOICES: Record<string, { key: string; label: Text }[]> = {
  direction: [
    { key: "entry", label: { fr: "Entrées", en: "Entries" } },
    { key: "exit", label: { fr: "Sorties", en: "Exits" } },
  ],
  groups: GROUPS.map((g) => ({
    key: g,
    label: (
      {
        boeny: { fr: "Boeny", en: "Boeny" },
        analamanga: { fr: "Analamanga", en: "Analamanga" },
        diana: { fr: "Diana", en: "Diana" },
        melaky: { fr: "Melaky", en: "Melaky" },
        other_regions: { fr: "Autres régions", en: "Other regions" },
        other_countries: { fr: "Autres pays", en: "Other countries" },
      } as Record<string, Text>
    )[g] as Text,
  })),
  sex: [
    { key: "female", label: { fr: "Femmes", en: "Women" } },
    { key: "male", label: { fr: "Hommes", en: "Men" } },
  ],
  age_band: [
    { key: "15_30", label: { fr: "15 - 30 ans", en: "15 - 30 years" } },
    { key: "30_plus", label: { fr: "30 ans et plus", en: "30 years and over" } },
    { key: "other", label: { fr: "Autres tranches d'âge", en: "Other age bands" } },
  ],
  regions: REGION_KEYS.map((k) => ({
    key: k,
    label: (
      {
        analamanga: { fr: "Analamanga", en: "Analamanga" },
        boeny: { fr: "Boeny", en: "Boeny" },
        diana: { fr: "Diana", en: "Diana" },
        melaky: { fr: "Melaky", en: "Melaky" },
        sofia: { fr: "Sofia", en: "Sofia" },
        other_regions: { fr: "Autres régions", en: "Other regions" },
        other_countries: { fr: "Autres pays", en: "Other countries" },
      } as Record<string, Text>
    )[k] as Text,
  })),
  transport_mode: TRANSPORT_MODES.map((k) => ({
    key: k,
    label: (
      {
        plane: { fr: "Avion", en: "Plane" },
        taxi_brousse: { fr: "Bus / taxi-brousse", en: "Bus / bush taxi" },
        car: { fr: "Voiture", en: "Car" },
        ferry: { fr: "Ferry", en: "Ferry" },
        sailboat: { fr: "Voilier", en: "Sailboat" },
        moto: { fr: "Moto", en: "Motorbike" },
        bus: { fr: "Bus", en: "Bus" },
      } as Record<string, Text>
    )[k] as Text,
  })),
  age_sex: [
    { key: "female_15_30", label: { fr: "Femmes, 15 - 30 ans", en: "Women, 15 - 30 years" } },
    { key: "male_15_30", label: { fr: "Hommes, 15 - 30 ans", en: "Men, 15 - 30 years" } },
    { key: "female_30_plus", label: { fr: "Femmes, 30 ans et plus", en: "Women, 30 years and over" } },
    { key: "male_30_plus", label: { fr: "Hommes, 30 ans et plus", en: "Men, 30 years and over" } },
  ],
  transport: [
    { key: "bus", label: { fr: "Bus / taxi-brousse", en: "Bus / bush taxi" } },
    { key: "boat", label: { fr: "Bateau", en: "Boat" } },
    { key: "plane", label: { fr: "Avion", en: "Plane" } },
    { key: "moto", label: { fr: "Moto", en: "Motorbike" } },
  ],
  yesno: [
    { key: "yes", label: { fr: "Oui", en: "Yes" } },
    { key: "no", label: { fr: "Non", en: "No" } },
  ],
  record_type: [
    { key: "site_opening", label: { fr: "Ouverture du point de suivi", en: "Monitoring point opening" } },
    { key: "alert", label: { fr: "Alerte", en: "Alert" } },
  ],
  alert_status: [
    { key: "open", label: { fr: "Ouverte", en: "Open" } },
    { key: "acknowledged", label: { fr: "Acquittée", en: "Acknowledged" } },
    { key: "resolved", label: { fr: "Résolue", en: "Resolved" } },
  ],
  severity: [
    { key: "warning", label: { fr: "Avertissement", en: "Warning" } },
    { key: "critical", label: { fr: "Critique", en: "Critical" } },
  ],
  sites: SITE_SPECS.map((s) => ({ key: s.code, label: { fr: s.fullName, en: s.fullName } })),
};
for (const q of HEALTH_QUESTIONS) {
  if (q.type !== "yesno") CHOICES[`q_${q.key}`] = (q.choices ?? []).map((c) => ({ key: c.key, label: { fr: c.fr, en: CHOICE_EN[c.key] ?? c.fr } }));
}

// -------------------------------------------------------------------------------------------- form schemas

interface Row {
  type: string;
  name: string;
  fr: string;
  en: string;
  required?: boolean;
}
const row = (type: string, name: string, fr: string, en: string, required = false): Row => ({ type, name, fr, en, required });

const QUALITY_ROWS: Row[] = [
  row("calculate", "data_complete", "Données complètes", "Complete data"),
  row("calculate", "delay_hours", "Délai de transmission (heures)", "Submission delay (hours)"),
  row("calculate", "duplicate_suspected", "Doublon suspecté", "Suspected duplicate"),
  row("calculate", "location_unresolved", "Lieu non résolu", "Unresolved place"),
];

const FORM_ROWS: Record<keyof typeof FORM_KEYS, Row[]> = {
  fmr: [
    row("datetime", "observed_at", "Date et heure d'observation", "Observation date and time", true),
    row("select_one sites", "site", "Point de suivi", "Monitoring point", true),
    row("select_one direction", "direction", "Direction du flux", "Flow direction", true),
    row("select_one groups", "origin_group", "Origine (entrées)", "Origin (entries)"),
    row("select_one groups", "destination_group", "Destination (sorties)", "Destination (exits)"),
    row("text", "place_label", "Lieu d'origine ou de destination", "Place of origin or destination"),
    ...QUALITY_ROWS,
  ],
  fms: [
    row("datetime", "observed_at", "Date et heure de l'entretien", "Interview date and time", true),
    row("select_one sites", "site", "Point de suivi", "Monitoring point", true),
    row("select_one direction", "direction", "Direction du déplacement", "Direction of travel", true),
    row("select_one sex", "sex", "Sexe", "Sex"),
    row("select_one age_band", "age_band", "Tranche d'âge", "Age band"),
    row("calculate", "age_sex", "Sexe et tranche d'âge", "Sex and age band"),
    row("select_one transport_mode", "transport_mode", "Moyen de transport", "Means of transport"),
    row("calculate", "transport_group", "Méthode de transport (groupe)", "Transport method (group)"),
    row("select_one regions", "origin_region", "Région d'origine", "Region of origin"),
    row("select_one regions", "destination_region", "Région de destination", "Region of destination"),
    row("text", "place_label", "Lieu de l'entretien", "Interview place"),
    ...HEALTH_QUESTIONS.map((q) => row(q.type === "yesno" ? "select_one yesno" : `${q.type === "multiple" ? "select_multiple" : "select_one"} q_${q.key}`, q.key, q.fr, q.en)),
    ...QUALITY_ROWS,
  ],
  sup: [
    row("datetime", "observed_at", "Date et heure", "Date and time", true),
    row("select_one sites", "site", "Point de suivi", "Monitoring point", true),
    row("select_one record_type", "record_type", "Type d'enregistrement", "Record type", true),
    row("select_one alert_status", "alert_status", "Statut de l'alerte", "Alert status"),
    row("select_one severity", "severity", "Gravité", "Severity"),
    ...QUALITY_ROWS,
  ],
};

/** KoBo-like content (survey, choices, translations) of a demonstration form. */
export function formContent(kind: keyof typeof FORM_KEYS): Record<string, unknown> {
  const rows = FORM_ROWS[kind];
  const lists = new Set<string>();
  for (const r of rows) {
    const m = /^select_(?:one|multiple) (\S+)$/.exec(r.type);
    if (m) lists.add(m[1] as string);
  }
  return {
    translations: ["Français (fr)", "English (en)"],
    survey: rows.map((r) => ({ type: r.type, name: r.name, label: [r.fr, r.en], required: r.required ? "true" : "false" })),
    choices: [...lists].flatMap((list) => (CHOICES[list] ?? []).map((c) => ({ list_name: list, name: c.key, label: [c.label.fr, c.label.en] }))),
    settings: { id_string: FORM_KEYS[kind], version: "vDEMO1", title: FORM_NAMES[kind] },
  };
}

/** Where time, place and subject are found in each form (forms.normalisation). */
export function formNormalisation(kind: keyof typeof FORM_KEYS): Record<string, unknown> {
  return {
    time: { field: "observed_at", timezone: "Indian/Antananarivo" },
    place: { labelField: "place_label", siteField: "site" },
    subject: { kind: "individual", attributes: kind === "fms" ? { sex: "sex", ageGroup: "age_band" } : {} },
  };
}

// ----------------------------------------------------------------------------------------------- indicators

type Filter = Extract<IndicatorDefinition, { kind: "count" }>["filter"];
const eq = (field: string, value: string): NonNullable<Filter> => ({ op: "eq", field, value });

export interface IndicatorSpec {
  code: string;
  name: Text;
  unit?: Text;
  description?: Text;
  formKey: string | null;
  definition: IndicatorDefinition;
  classification?: { method: "quantile" | "equal" | "manual"; classes: number; breaks?: number[]; palette?: string };
  display: Record<string, unknown>;
  drilldownFields?: string[];
}

const labelsOf = (list: string): Record<string, Text> => Object.fromEntries((CHOICES[list] ?? []).map((c) => [c.key, c.label]));

function breakdown(
  code: string,
  name: Text,
  formKey: string | null,
  field: string,
  list: string,
  sortOrder: number,
  extra: { filter?: Filter; questionType?: string; favourable?: string; multiple?: boolean; survey?: boolean } = {},
): IndicatorSpec {
  return {
    code,
    name,
    formKey,
    definition: { kind: "breakdown", field, multiple: extra.multiple ?? false, ...(extra.filter ? { filter: extra.filter } : {}) },
    display: {
      decimals: 0,
      kpi: false,
      sortOrder,
      direction: "neutral",
      mapLayer: false,
      choiceLabels: labelsOf(list),
      ...(extra.questionType ? { questionType: extra.questionType } : {}),
      ...(extra.favourable ? { favourable: extra.favourable } : {}),
      // Survey questions: answers in the order of the form, shares rounded one by one on all respondents (the figures of the capture), unanswered counted.
      ...(extra.survey ? { choiceOrder: (CHOICES[list] ?? []).map((c) => c.key), shareRounding: "round", shareBase: "respondents" } : {}),
    },
  };
}

export function indicatorSpecs(): IndicatorSpec[] {
  const fmr = FORM_KEYS.fmr;
  const fms = FORM_KEYS.fms;
  const sup = FORM_KEYS.sup;
  const flows = { decimals: 0, kpi: true, direction: "neutral", mapLayer: false, theme: "flows" };
  const list: IndicatorSpec[] = [
    {
      code: "observed",
      name: { fr: "Voyageurs observés", en: "Observed travellers" },
      unit: { fr: "voyageurs", en: "travellers" },
      formKey: fmr,
      definition: { kind: "count" },
      display: { ...flows, sortOrder: 10 },
      drilldownFields: ["site", "direction", "observed_at"],
    },
    {
      code: "interviews",
      name: { fr: "Entretiens réalisés", en: "Interviews completed" },
      unit: { fr: "entretiens", en: "interviews" },
      formKey: fms,
      definition: { kind: "count" },
      display: { ...flows, sortOrder: 20 },
      drilldownFields: ["site", "direction", "observed_at"],
    },
    {
      code: "entries",
      name: { fr: "Entrées", en: "Entries" },
      description: { fr: "Voyageurs entrant à Mahajanga ; sur la carte, répartis par région d'origine.", en: "Travellers entering Mahajanga; on the map, split by region of origin." },
      unit: { fr: "voyageurs", en: "travellers" },
      formKey: fmr,
      definition: { kind: "count", filter: eq("direction", "entry") },
      classification: { method: "quantile", classes: 5 },
      display: { ...flows, sortOrder: 30, mapLayer: true, theme: "Flux" },
      drilldownFields: ["site", "origin_group", "observed_at"],
    },
    {
      code: "exits",
      name: { fr: "Sorties", en: "Exits" },
      description: { fr: "Voyageurs quittant Mahajanga ; sur la carte, répartis par région de destination.", en: "Travellers leaving Mahajanga; on the map, split by region of destination." },
      unit: { fr: "voyageurs", en: "travellers" },
      formKey: fmr,
      definition: { kind: "count", filter: eq("direction", "exit") },
      classification: { method: "quantile", classes: 5 },
      display: { ...flows, sortOrder: 40, mapLayer: true, theme: "Flux" },
      drilldownFields: ["site", "destination_group", "observed_at"],
    },
    {
      code: "active_points",
      name: { fr: "Points de suivi actifs", en: "Active monitoring points" },
      unit: { fr: "points", en: "points" },
      formKey: sup,
      definition: { kind: "count", filter: eq("record_type", "site_opening") },
      display: { ...flows, sortOrder: 50 },
    },
    {
      code: "open_alerts",
      name: { fr: "Alertes ouvertes", en: "Open alerts" },
      unit: { fr: "alertes", en: "alerts" },
      formKey: sup,
      definition: { kind: "count", filter: { op: "and", conditions: [eq("record_type", "alert"), eq("alert_status", "open")] } },
      display: { ...flows, sortOrder: 60, direction: "higher_is_worse" },
    },
    {
      code: "completeness",
      name: { fr: "Complétude", en: "Completeness" },
      description: { fr: "Part des enregistrements dont les champs obligatoires sont renseignés.", en: "Share of records whose required fields are filled." },
      unit: { fr: "%", en: "%" },
      formKey: null,
      // Quality metrics computed at normalisation (ADR-0019), exposed by analytics_observations as "_" keys: the denominator is
      // the records whose metric is known (a form without required questions has no completeness).
      definition: {
        kind: "ratio",
        numerator: { kind: "count", filter: eq("_complete", "yes") },
        denominator: { kind: "count", filter: { op: "exists", field: "_complete" } },
        scale: 100,
      },
      display: { decimals: 1, kpi: false, sortOrder: 70, direction: "higher_is_better", mapLayer: false, theme: "quality" },
    },
    {
      code: "timeliness",
      name: { fr: "Promptitude (moins de 24 h)", en: "Timeliness (under 24 h)" },
      description: { fr: "Part des enregistrements transmis moins de 24 heures après l'observation.", en: "Share of records submitted less than 24 hours after the observation." },
      unit: { fr: "%", en: "%" },
      formKey: null,
      definition: {
        kind: "ratio",
        numerator: { kind: "count", filter: { op: "lt", field: "_delay_hours", value: 24 } },
        denominator: { kind: "count", filter: { op: "exists", field: "_delay_hours" } },
        scale: 100,
      },
      display: { decimals: 1, kpi: false, sortOrder: 80, direction: "higher_is_better", mapLayer: false, theme: "quality" },
    },
    {
      code: "duplicates",
      name: { fr: "Doublons détectés", en: "Duplicates detected" },
      unit: { fr: "enregistrements", en: "records" },
      formKey: null,
      definition: { kind: "count", filter: eq("_duplicate", "yes") },
      display: { decimals: 0, kpi: false, sortOrder: 90, direction: "higher_is_worse", mapLayer: false, theme: "quality" },
    },
    {
      code: "unresolved_locations",
      name: { fr: "Enregistrements sans lieu résolu", en: "Records without a resolved place" },
      unit: { fr: "enregistrements", en: "records" },
      formKey: null,
      definition: { kind: "count", filter: eq("location_unresolved", "yes") },
      display: { decimals: 0, kpi: false, sortOrder: 100, direction: "higher_is_worse", mapLayer: false, theme: "quality" },
    },
    breakdown("origin_regions", { fr: "Principales régions d'origine", en: "Main regions of origin" }, fmr, "origin_group", "groups", 110, { filter: eq("direction", "entry") }),
    breakdown("destination_regions", { fr: "Principales régions de destination", en: "Main regions of destination" }, fmr, "destination_group", "groups", 120, { filter: eq("direction", "exit") }),
    breakdown("flow_direction", { fr: "Flux enregistrés", en: "Recorded flows" }, fmr, "direction", "direction", 130),
    // Profile of the interviewed travellers. Not attached to the form (so that the survey screen lists health questions only);
    // the `exists` filter keeps interviews only (a field that exists in the FMS form alone).
    // Tables of the monitoring point pages (interview answers; the labels keep Sofia apart from the other regions).
    breakdown("site_origin", { fr: "Origine des flux (point de suivi)", en: "Origin of flows (monitoring point)" }, null, "origin_region", "regions", 125, { filter: { op: "exists", field: "origin_region" } }),
    breakdown("site_destination", { fr: "Destination des flux (point de suivi)", en: "Destination of flows (monitoring point)" }, null, "destination_region", "regions", 126, {
      filter: { op: "exists", field: "destination_region" },
    }),
    breakdown("site_transport", { fr: "Moyens de transport (point de suivi)", en: "Means of transport (monitoring point)" }, null, "transport_mode", "transport_mode", 127, { filter: { op: "exists", field: "transport_mode" } }),
    breakdown("interview_direction", { fr: "Direction des flux", en: "Direction of flows" }, null, "direction", "direction", 140, { filter: { op: "exists", field: "age_band" } }),
    breakdown("sex", { fr: "Sexe des voyageurs interrogés", en: "Sex of interviewed travellers" }, null, "sex", "sex", 150, { filter: { op: "exists", field: "sex" } }),
    breakdown("age_sex", { fr: "Profil démographique", en: "Demographic profile" }, null, "age_sex", "age_sex", 160, { filter: { op: "exists", field: "age_sex" } }),
    breakdown("transport_modes", { fr: "Méthodes de transport", en: "Transport methods" }, null, "transport_group", "transport", 170, { filter: { op: "exists", field: "transport_group" } }),
  ];
  const band = (code: string, sex: string, age: string, fr: string, en: string, order: number): IndicatorSpec => ({
    code,
    name: { fr, en },
    unit: { fr: "entretiens", en: "interviews" },
    formKey: fms,
    definition: { kind: "count", filter: { op: "and", conditions: [eq("sex", sex), eq("age_band", age)] } },
    display: { decimals: 0, kpi: false, sortOrder: order, direction: "neutral", mapLayer: false, theme: "profile" },
  });
  list.push(
    band("fms_f_15_30", "female", "15_30", "Femmes de 15 à 30 ans", "Women aged 15 to 30", 180),
    band("fms_m_15_30", "male", "15_30", "Hommes de 15 à 30 ans", "Men aged 15 to 30", 190),
    band("fms_f_30_plus", "female", "30_plus", "Femmes de 30 ans et plus", "Women aged 30 and over", 200),
    band("fms_m_30_plus", "male", "30_plus", "Hommes de 30 ans et plus", "Men aged 30 and over", 210),
  );
  HEALTH_QUESTIONS.forEach((q, i) => {
    const spec = breakdown(q.key, { fr: q.fr, en: q.en }, fms, q.key, q.type === "yesno" ? "yesno" : `q_${q.key}`, 300 + i * 10, {
      questionType: q.type,
      survey: true,
      multiple: q.type === "multiple",
      ...(q.favourable ? { favourable: q.favourable } : {}),
    });
    list.push(spec);
  });
  return list;
}

// ---------------------------------------------------------------------------------------------- settings

/** Per-project configuration read by the monitoring points and survey screens (docs/api/analytics.md). */
export function sitePages() {
  return {
    entries: "entries",
    exits: "exits",
    observed: "observed",
    origin: "site_origin",
    destination: "site_destination",
    transport: "site_transport",
    sex: "sex",
    ageBands: [
      { key: "15_30", label: { fr: "15 - 30 ans", en: "15 - 30 years" }, female: "fms_f_15_30", male: "fms_m_15_30" },
      { key: "30_plus", label: { fr: "30 ans et plus", en: "30 years and over" }, female: "fms_f_30_plus", male: "fms_m_30_plus" },
    ],
    // Tables: origins and destinations follow the order of the regions with shares rounded one by one, means of transport the number of answers.
    tables: {
      origin: { sort: "order", order: [...REGION_KEYS], rounding: "round" },
      destination: { sort: "order", order: [...REGION_KEYS], rounding: "round" },
      transport: { sort: "count", order: [...TRANSPORT_MODES] },
    },
    silentAfterHours: 48,
    // Forms listed on the page of a point, in this order (form key -> short name and version).
    forms: [
      { formKey: FORM_KEYS.fmr, name: "FMR", version: "v3" },
      { formKey: FORM_KEYS.fms, name: "FMS", version: "v3" },
    ],
    // Where the geocoding state of a point is read in the records: flag and label fields.
    unresolved: { flagField: "location_unresolved", labelField: "place_label" },
    sites: Object.fromEntries(
      SITE_SPECS.map((s) => [
        s.code,
        {
          description: s.page.description,
          collectionSchedule: s.page.schedule,
          enumerators: s.page.enumerators,
          supervisors: s.page.supervisors,
          dailyAverageObserved: s.page.dailyAverageObserved,
          symbol: s.page.symbol,
        },
      ]),
    ),
  };
}

/**
 * Map configuration (settings.analytics.map): the pseudo region "Autres pays" stands for other countries, so its flows are
 * drawn from an anchor in the Mozambique Channel (north-west of the island) instead of a region of Madagascar.
 */
export function mapSettings() {
  return {
    abroadUnits: [{ code: unitCode(ABROAD_NAME), label: { fr: "Autres pays", en: "Other countries" }, anchor: [43.4, -12.9] as [number, number] }],
  };
}

/** Survey screen configuration (settings.analytics.survey): the description shown in the sub-title. */
export function surveySettings() {
  return { description: { fr: "approche One Health", en: "One Health approach" } };
}

// ---------------------------------------------------------------------------------------------- thresholds

export interface ThresholdSpec {
  name: string;
  indicator: string;
  rule: Record<string, unknown>;
  targetLevel: "country" | "site";
  severity: "warning" | "critical";
  minRepeatMinutes: number;
}

export function thresholdSpecs(absoluteLimit: number): ThresholdSpec[] {
  return [
    {
      name: "Entrées par point : hausse de 50 % sur 7 jours",
      indicator: "entries",
      rule: { type: "relative", percent: 50, days: 7, minCurrent: 20, zeroBaselineValue: null },
      targetLevel: "site",
      severity: "critical",
      minRepeatMinutes: 1440,
    },
    {
      name: "Entrées (national) : hausse de 100 % sur 7 jours",
      indicator: "entries",
      rule: { type: "relative", percent: 100, days: 7, minCurrent: 50, zeroBaselineValue: null },
      targetLevel: "country",
      severity: "critical",
      minRepeatMinutes: 1440,
    },
    {
      name: "Pic quotidien d'entrées par point",
      indicator: "entries",
      rule: { type: "absolute", operator: "gt", value: absoluteLimit, windowDays: 1 },
      targetLevel: "site",
      severity: "warning",
      minRepeatMinutes: 1440,
    },
  ];
}

// Fictitious but readable recipients; the reserved ".test" domain guarantees no message ever leaves the server (RFC 6761).
export const RECIPIENTS = [
  { channel: "email", address: "point-focal.mahajanga@demo.mdp.test" },
  { channel: "email", address: "surveillance.boeny@demo.mdp.test" },
];
export const ALL_STATES = ["ingested", "provisional", "under_review", "validated", "published"];

// ---------------------------------------------------------------------------------------------- dashboard

const range = (from: string, to: string) => ({ period: { kind: "range" as const, from, to } });
const LAST_DAY = range(ROUND_END, ROUND_END);

function kpi(title: string, indicator: string, extra: Partial<FeWidget> = {}): FeWidget {
  return { type: "keyFigure", title, layout: { w: 3, h: 1 }, indicatorId: indicator, groupBy: "none", filters: {}, options: {}, ...extra };
}

/**
 * Factory composition of the default dashboard (R-DB-7), reproducing docs/design/mockups/dashboard.png with the existing
 * widget types. `indicatorId` holds indicator CODES; they are resolved to ids when the dashboard is written.
 */
export function demoDashboard(): { filters: Record<string, unknown>; widgets: FeWidget[] } {
  return {
    filters: range(ROUND_START, ROUND_END),
    widgets: [
      kpi("Voyageurs observés", "observed"),
      kpi("Entretiens réalisés", "interviews"),
      kpi("Entrées", "entries", { options: { favourable: "up", compareDays: 7 } }),
      kpi("Sorties", "exits"),
      kpi("Points de suivi actifs", "active_points"),
      kpi("Alertes ouvertes", "open_alerts"),
      // No typed title: the dashboard names these figures after their indicator, dated in the interface language
      // (a stored title has a single language and stayed French in the English interface).
      kpi("", "observed", { filters: LAST_DAY }),
      kpi("", "entries", { filters: LAST_DAY }),
      { type: "map", title: "Carte des flux - Madagascar", layout: { w: 8, h: 3 }, indicatorId: "entries", filters: {}, options: { mapLayer: "entries" } },
      {
        type: "bar",
        title: "Principales régions d'origine",
        layout: { w: 4, h: 3 },
        indicatorId: "origin_regions",
        groupBy: "field",
        groupField: "origin_group",
        filters: {},
        options: { horizontal: true },
      },
      kpi("Complétude", "completeness"),
      kpi("Promptitude (moins de 24 h)", "timeliness"),
      kpi("Doublons détectés", "duplicates"),
      kpi("Enregistrements sans lieu résolu", "unresolved_locations"),
      {
        type: "stackedBar",
        title: "", // translated block title of the dashboard
        layout: { w: 12, h: 2 },
        indicatorId: "flow_direction",
        groupBy: "time",
        step: "day",
        filters: {},
        options: {},
      },
      { type: "donut", title: "Direction des flux", layout: { w: 4, h: 2 }, indicatorId: "interview_direction", groupBy: "field", groupField: "direction", filters: {}, options: {} },
      {
        type: "bar",
        title: "Profil démographique",
        layout: { w: 4, h: 2 },
        indicatorId: "age_sex",
        groupBy: "field",
        groupField: "age_sex",
        filters: {},
        options: { horizontal: true },
      },
      {
        type: "bar",
        title: "Méthodes de transport",
        layout: { w: 4, h: 2 },
        indicatorId: "transport_modes",
        groupBy: "field",
        groupField: "transport_group",
        filters: {},
        options: { horizontal: true },
      },
    ],
  };
}
