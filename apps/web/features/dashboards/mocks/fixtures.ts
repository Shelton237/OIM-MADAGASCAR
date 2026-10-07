import type {
  AdminUnit,
  DashboardConfig,
  FormField,
  FormSummary,
  Indicator,
  QueryResult,
  Site,
  SurveyQuestion,
} from "../types";

/** Synthetic data only (docs/SPRINT2.md). Shapes follow the proposals of docs/design/01 to 03. */
export const PROJECT_ID = "p0000000-0000-4000-8000-000000000001";
export const AS_OF = "2026-03-16T08:30:00Z";

export const INDICATORS: Indicator[] = [
  { id: "ind-entries", code: "entries", label: { fr: "Entrées", en: "Entries" }, unit: null, dimensions: ["none", "time", "site", "adminUnit"] },
  { id: "ind-exits", code: "exits", label: { fr: "Sorties", en: "Exits" }, unit: null, dimensions: ["none", "time", "site"] },
  { id: "ind-transport", code: "transport", label: { fr: "Mode de transport", en: "Mode of transport" }, unit: null, dimensions: ["field", "site"] },
];

export const SITES: Site[] = [
  { id: "s1", shortName: "Aéroport", name: { fr: "Aéroport de test", en: "Test airport" }, type: "air", status: "active" },
  { id: "s2", shortName: "Gare", name: { fr: "Gare routière de test", en: "Test bus station" }, type: "road", status: "active" },
];

export const UNITS: AdminUnit[] = [
  { id: "u1", code: "D001", name: "District Alpha", level: "district" },
  { id: "u2", code: "D002", name: "District Beta", level: "district" },
];

export const FORMS: FormSummary[] = [{ id: "f1", name: { fr: "Registre des flux", en: "Flow register" }, version: "v3" }];

export const FORM_FIELDS: FormField[] = [
  {
    key: "transport",
    label: { fr: "Mode de transport", en: "Mode of transport" },
    type: "select_one",
    choices: [
      { key: "bus", label: { fr: "Bus", en: "Bus" } },
      { key: "plane", label: { fr: "Avion", en: "Plane" } },
    ],
  },
  { key: "age", label: { fr: "Âge", en: "Age" }, type: "integer" },
];

export function day(n: number): string {
  return new Date(Date.UTC(2026, 2, n)).toISOString().slice(0, 10);
}

export const KEY_FIGURE: QueryResult = {
  asOf: AS_OF,
  provisionalShare: 0.12,
  value: 3959,
  deltaPct: 4.2,
  base: 3959,
  unit: null,
};

export const TIME_SERIES: QueryResult = {
  asOf: AS_OF,
  provisionalShare: 0.12,
  series: [
    {
      key: "entries",
      label: { fr: "Entrées", en: "Entries" },
      points: [1, 2, 3, 4].map((d, i) => ({ x: day(d), y: 100 + i * 10 })),
    },
    {
      key: "exits",
      label: { fr: "Sorties", en: "Exits" },
      points: [1, 2, 3, 4].map((d, i) => ({ x: day(d), y: 80 + i * 5 })),
    },
  ],
};

export const BAR_BY_SITE: QueryResult = {
  asOf: AS_OF,
  provisionalShare: 0,
  series: [
    {
      key: "entries",
      label: { fr: "Entrées", en: "Entries" },
      points: [
        { x: "s1", label: "Aéroport", y: 300 },
        { x: "s2", label: "Gare", y: 120 },
      ],
    },
  ],
};

export const TABLE_RESULT: QueryResult = {
  asOf: AS_OF,
  provisionalShare: 0,
  columns: [
    { key: "site", label: { fr: "Site", en: "Site" } },
    { key: "count", label: { fr: "Nombre", en: "Count" }, numeric: true },
  ],
  rows: [
    { site: "Gare", count: 120 },
    { site: "Aéroport", count: 300 },
  ],
};

export function buildDashboard(over: Partial<DashboardConfig> = {}): DashboardConfig {
  return {
    id: "d1",
    projectId: PROJECT_ID,
    name: "Tableau par défaut",
    visibility: "project",
    isDefault: true,
    ownerId: "22222222-2222-4222-8222-222222222222",
    updatedAt: "2026-03-10T10:00:00Z",
    filters: { period: { kind: "preset", preset: "last30" } },
    widgets: [
      {
        id: "w1",
        type: "keyFigure",
        title: "Entrées cumulées",
        layout: { w: 3, h: 1 },
        indicatorId: "ind-entries",
        groupBy: "none",
        filters: {},
        options: { favourable: "up" },
      },
      {
        id: "w2",
        type: "text",
        title: "Note",
        layout: { w: 6, h: 1 },
        filters: {},
        options: { text: "Données de test." },
      },
    ],
    ...over,
  };
}

export const SURVEY_QUESTIONS: SurveyQuestion[] = [
  {
    questionKey: "channel",
    label: { fr: "Canal d'information", en: "Information channel" },
    type: "single",
    base: 120,
    asOf: AS_OF,
    provisionalShare: 0.1,
    choices: [
      { choiceKey: "radio", label: { fr: "Radio", en: "Radio" }, count: 72, share: 60 },
      { choiceKey: "social", label: { fr: "Réseaux sociaux", en: "Social media" }, count: 48, share: 40 },
    ],
  },
  {
    questionKey: "small",
    label: { fr: "Question à petit effectif", en: "Small-sample question" },
    type: "single",
    base: 3,
    suppressed: true,
    asOf: AS_OF,
    provisionalShare: 0,
    choices: [],
  },
  {
    questionKey: "aware",
    label: { fr: "Connaît le signalement", en: "Knows the reporting channel" },
    type: "yesno",
    base: 100,
    yesShare: 46,
    asOf: AS_OF,
    provisionalShare: 0,
  },
];
