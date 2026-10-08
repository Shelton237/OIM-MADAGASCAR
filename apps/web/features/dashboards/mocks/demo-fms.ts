import { http, HttpResponse, type RequestHandler } from "msw";
import type { SurveyQuestion } from "../types";
import { DEMO_AS_OF } from "./demo";

/**
 * Synthetic answers of the survey endpoints for the demonstration project (docs/api/analytics.md): the figures of
 * docs/design/mockups/enquete-sante.png. No real data.
 */
const RESPONDENTS = 2709;

type Row = [string, string, string, number];

function choice(key: string, fr: string, en: string, type: "single" | "multiple", rows: Row[]): SurveyQuestion {
  return {
    questionKey: key,
    label: { fr, en },
    type,
    base: RESPONDENTS,
    asOf: DEMO_AS_OF,
    provisionalShare: 0,
    choices: rows.map(([k, f, e, share]) => ({
      choiceKey: k,
      label: { fr: f, en: e },
      count: Math.round((share / 100) * RESPONDENTS),
      share,
    })),
  };
}

function yesno(key: string, fr: string, en: string, yes: number): SurveyQuestion {
  return { questionKey: key, label: { fr, en }, type: "yesno", base: RESPONDENTS, yesShare: yes, asOf: DEMO_AS_OF, provisionalShare: 0 };
}

export const DEMO_QUESTIONS: SurveyQuestion[] = [
  choice("info_channel", "Canal d'information sur le Mpox", "Mpox information channel", "single", [
    ["social", "Réseaux sociaux", "Social media", 38],
    ["tv", "Télévision", "Television", 26],
    ["radio", "Radio", "Radio", 17],
    ["family", "Famille / ami", "Family / friend", 12],
    ["chw", "Agent communautaire", "Community health worker", 5],
    ["clinic", "Centre de santé", "Health centre", 2],
  ]),
  choice("transmission", "Connaissance du mode de transmission", "Knowledge of the mode of transmission", "multiple", [
    ["contact", "Contact direct", "Direct contact", 72],
    ["air", "Voie aérienne", "Airborne", 14],
    ["sexual", "Transmission sexuelle", "Sexual transmission", 9],
    ["unknown", "Ne sait pas", "Does not know", 3],
    ["objects", "Objets contaminés", "Contaminated objects", 2],
    ["animals", "Animaux infectés", "Infected animals", 0],
  ]),
  choice("symptoms", "Symptômes connus du Mpox", "Known Mpox symptoms", "multiple", [
    ["rash", "Éruptions cutanées", "Skin rash", 43],
    ["muscle", "Douleurs musculaires", "Muscle pain", 18],
    ["nodes", "Ganglions enflés", "Swollen lymph nodes", 16],
    ["head", "Maux de tête", "Headache", 16],
    ["unknown", "Ne sait pas", "Does not know", 8],
  ]),
  choice("reason", "Raison du voyage", "Reason for travel", "single", [
    ["family", "Rejoindre la famille / se marier", "Join family / marry", 29],
    ["work", "Travailler, chercher du travail", "Work, look for work", 25],
    ["visit", "Visite temporaire, commerce", "Temporary visit, trade", 25],
    ["return", "Retour au lieu d'origine", "Return to place of origin", 12],
    ["study", "Études", "Studies", 5],
    ["services", "Accéder à des services", "Access services", 2],
  ]),
  choice("education", "Niveau d'éducation", "Level of education", "single", [
    ["secondary", "Secondaire", "Secondary", 35],
    ["degree", "Licence", "Bachelor", 29],
    ["secondary_inc", "Secondaire incomplet", "Incomplete secondary", 15],
    ["primary", "Primaire", "Primary", 11],
    ["technical", "Formation technique", "Technical training", 6],
    ["master", "Master", "Master", 2],
  ]),
  choice("stay", "Durée du séjour", "Length of stay", "single", [
    ["week", "1 jour à 1 semaine", "1 day to 1 week", 34],
    ["3m", "Moins de 3 mois", "Under 3 months", 25],
    ["unknown", "Ne sait pas", "Does not know", 13],
    ["5y", "Plus de 5 ans", "Over 5 years", 12],
    ["12m", "3 à 12 mois", "3 to 12 months", 9],
    ["2y", "2 à 5 ans", "2 to 5 years", 3],
  ]),
  yesno("reporting", "Conscient du mécanisme de signalement", "Aware of the reporting mechanism", 46),
  yesno("hiv_test", "A effectué un test VIH", "Has had an HIV test", 15),
  yesno("avoid_contact", "Évite le contact avec des malades", "Avoids contact with sick people", 39),
  yesno("protection", "Utilise des mesures de protection", "Uses protective measures", 22),
  yesno("bednet", "Dort sous moustiquaire imprégnée", "Sleeps under an impregnated bed net", 83),
  yesno("cough", "Épisode de toux récent", "Recent cough episode", 9),
  yesno("bushmeat", "Chasse, vend ou consomme viande sauvage", "Hunts, sells or eats bushmeat", 30),
  yesno("livestock", "Voyage avec du bétail", "Travels with livestock", 7),
];

export function fmsDemoHandlers(): RequestHandler[] {
  return [
    http.get("*/api/analytics/survey", () => HttpResponse.json({ items: [{ formId: "fms", name: { fr: "Flow Monitoring Survey", en: "Flow Monitoring Survey" } }] })),
    http.get("*/api/analytics/survey/:id/summary", () =>
      HttpResponse.json({
        form: { name: { fr: "Flow Monitoring Survey", en: "Flow Monitoring Survey" } },
        description: { fr: "approche One Health", en: "One Health approach" },
        respondentCount: RESPONDENTS,
        asOf: DEMO_AS_OF,
        provisionalShare: 0,
        minCount: 5,
      }),
    ),
    http.get("*/api/analytics/survey/:id/questions", () => HttpResponse.json({ items: DEMO_QUESTIONS })),
  ];
}
