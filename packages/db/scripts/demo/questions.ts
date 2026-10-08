/** Health questions of the demonstration interview form (FMS). Shares come from the design mock-up and are fictional. */

export interface Question {
  key: string;
  fr: string;
  en: string;
  type: "single" | "multiple" | "yesno";
  choices?: { key: string; fr: string; weight: number }[];
  /** Share of "yes" answers, 0-100 (type yesno). For `single` and `multiple`, `weight` is the share of respondents, 0-100, as printed on the mock-up. */
  yesShare?: number;
  favourable?: "up" | "down";
}

const single = (key: string, fr: string, en: string, choices: [string, string, number][]): Question => ({
  key,
  fr,
  en,
  type: "single",
  choices: choices.map(([k, f, weight]) => ({ key: k, fr: f, weight })),
});
const multiple = (key: string, fr: string, en: string, choices: [string, string, number][]): Question => ({ ...single(key, fr, en, choices), type: "multiple" });
const yesno = (key: string, fr: string, en: string, yesShare: number, favourable: "up" | "down"): Question => ({ key, fr, en, type: "yesno", yesShare, favourable });

/** English labels of the answers (keys are unique per meaning; "dont_know" is shared). */
export const CHOICE_EN: Record<string, string> = {
  social_media: "Social media",
  television: "Television",
  radio: "Radio",
  family_friend: "Family / friend",
  community_agent: "Community agent",
  health_centre: "Health centre",
  direct_contact: "Direct contact",
  airborne: "Airborne",
  sexual: "Sexual transmission",
  dont_know: "Don't know",
  contaminated_objects: "Contaminated objects",
  infected_animals: "Infected animals",
  skin_rash: "Skin rash",
  muscle_pain: "Muscle pain",
  swollen_nodes: "Swollen lymph nodes",
  headache: "Headache",
  family_marriage: "Joining family / getting married",
  work: "Work, looking for work",
  visit_trade: "Temporary visit, trade",
  return_origin: "Return to place of origin",
  studies: "Studies",
  services: "Accessing services",
  secondary: "Secondary",
  degree: "Bachelor's degree",
  secondary_incomplete: "Incomplete secondary",
  primary: "Primary",
  technical: "Technical training",
  master: "Master's degree",
  week_or_less: "1 day to 1 week",
  under_3_months: "Under 3 months",
  over_5_years: "Over 5 years",
  "3_to_12_months": "3 to 12 months",
  "2_to_5_years": "2 to 5 years",
};

export const HEALTH_QUESTIONS: Question[] = [
  single("info_channel", "Canal d'information sur le Mpox", "Mpox information channel", [
    ["social_media", "Réseaux sociaux", 38],
    ["television", "Télévision", 26],
    ["radio", "Radio", 17],
    ["family_friend", "Famille / ami", 12],
    ["community_agent", "Agent communautaire", 5],
    ["health_centre", "Centre de santé", 2],
  ]),
  single("transmission_knowledge", "Connaissance du mode de transmission", "Knowledge of the transmission route", [
    ["direct_contact", "Contact direct", 72],
    ["airborne", "Voie aérienne", 14],
    ["sexual", "Transmission sexuelle", 9],
    ["dont_know", "Ne sait pas", 3],
    ["contaminated_objects", "Objets contaminés", 2],
    ["infected_animals", "Animaux infectés", 0],
  ]),
  multiple("symptoms_known", "Symptômes connus du Mpox", "Known Mpox symptoms", [
    ["skin_rash", "Éruptions cutanées", 43],
    ["muscle_pain", "Douleurs musculaires", 18],
    ["swollen_nodes", "Ganglions enflés", 16],
    ["headache", "Maux de tête", 16],
    ["dont_know", "Ne sait pas", 8],
  ]),
  single("travel_reason", "Raison du voyage", "Reason for travelling", [
    ["family_marriage", "Rejoindre la famille / se marier", 29],
    ["work", "Travailler, chercher du travail", 25],
    ["visit_trade", "Visite temporaire, commerce", 25],
    ["return_origin", "Retour au lieu d'origine", 12],
    ["studies", "Études", 5],
    ["services", "Accéder à des services", 2],
  ]),
  single("education_level", "Niveau d'éducation", "Level of education", [
    ["secondary", "Secondaire", 35],
    ["degree", "Licence", 29],
    ["secondary_incomplete", "Secondaire incomplet", 15],
    ["primary", "Primaire", 11],
    ["technical", "Formation technique", 6],
    ["master", "Master", 2],
  ]),
  single("stay_duration", "Durée du séjour", "Length of stay", [
    ["week_or_less", "1 jour à 1 semaine", 34],
    ["under_3_months", "Moins de 3 mois", 25],
    ["dont_know", "Ne sait pas", 13],
    ["over_5_years", "Plus de 5 ans", 12],
    ["3_to_12_months", "3 à 12 mois", 9],
    ["2_to_5_years", "2 à 5 ans", 3],
  ]),
  yesno("aware_reporting", "Conscient du mécanisme de signalement", "Aware of the reporting mechanism", 46, "up"),
  yesno("hiv_test", "A effectué un test VIH", "Has taken an HIV test", 15, "up"),
  yesno("avoids_sick_contact", "Évite le contact avec des malades", "Avoids contact with sick people", 39, "up"),
  yesno("protective_measures", "Utilise des mesures de protection", "Uses protective measures", 22, "up"),
  yesno("uses_bednet", "Dort sous moustiquaire imprégnée", "Sleeps under a treated bed net", 83, "up"),
  yesno("recent_cough", "Épisode de toux récent", "Recent cough episode", 9, "down"),
  yesno("bushmeat", "Chasse, vend ou consomme viande sauvage", "Hunts, sells or eats bushmeat", 30, "down"),
  yesno("travels_with_livestock", "Voyage avec du bétail", "Travels with livestock", 7, "down"),
];
