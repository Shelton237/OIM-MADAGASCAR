import type { IndicatorDefinition, LocalizedText } from "@mdp/shared";
import type { IndicatorPack, PackIndicator } from "./types";

/**
 * Indicators of the DTM questionnaires of the Pandemic Fund programme (IOM Madagascar): the flow monitoring register
 * (FMR, one record per observed group) and the flow monitoring survey (FMS, one record per interviewed traveller).
 * This file is data, not logic (ADR-0004): fields are XLSForm question names, resolved to the keys of the records of
 * the form chosen in the project when the pack is applied, and answer labels come from the questionnaire itself.
 * Every indicator created from it stays editable; applying the pack again never overwrites one.
 *
 * Left out on purpose, to be decided with IOM: the questions on the health of the respondent or of relatives
 * (symptoms, contacts, care sought), and every free-text answer.
 */

const TRAVELLERS: LocalizedText = { fr: "voyageurs", en: "travellers" };
const RESPONDENTS: LocalizedText = { fr: "répondants", en: "respondents" };
const HEAD_COUNT = "_subject_count";

const movement = (value: string): IndicatorDefinition => ({ kind: "sum", field: HEAD_COUNT, filter: { op: "eq", field: "type_mouvement", value } });

/** Head count kept in two questions of the register: asked on entry, and on exit or transit. */
const people = (enter: string, leave: string): IndicatorDefinition => ({ kind: "sum", field: enter, plus: [leave] });

const flow = (sortOrder: number, extra: Record<string, unknown> = {}) => ({ decimals: 0, kpi: true, sortOrder, direction: "neutral", mapLayer: false, ...extra });

/** Share of the travellers of the register by answer to a question: each group weighs its head count. */
function share(code: string, question: string, sortOrder: number, name: LocalizedText): PackIndicator {
  return {
    code,
    form: "fmr",
    name,
    unit: TRAVELLERS,
    definition: { kind: "breakdown", field: question, multiple: false, weight: HEAD_COUNT },
    display: { decimals: 0, kpi: false, sortOrder, direction: "neutral", mapLayer: false },
    choicesOf: question,
  };
}

/** Question of the survey screen: one breakdown per question, answers in the order of the questionnaire. */
function question(
  code: string,
  name: string,
  sortOrder: number,
  label: LocalizedText,
  extra: { type?: "single" | "multiple" | "yesno"; favourable?: "up" | "down" } = {},
): PackIndicator {
  const type = extra.type ?? "single";
  return {
    code,
    form: "fms",
    name: label,
    unit: RESPONDENTS,
    definition: { kind: "breakdown", field: name, multiple: type === "multiple" },
    display: { decimals: 0, kpi: false, sortOrder, direction: "neutral", mapLayer: false, questionType: type, ...(extra.favourable ? { favourable: extra.favourable } : {}) },
    choicesOf: name,
  };
}

export const DTM_PACK: IndicatorPack = {
  key: "dtm",
  label: { fr: "Suivi des flux DTM (registre FMR et enquête FMS)", en: "DTM flow monitoring (FMR register and FMS survey)" },
  forms: {
    fmr: {
      label: { fr: "Registre de suivi des flux (FMR)", en: "Flow monitoring register (FMR)" },
      shortName: "FMR",
      requires: ["m0641_fmr_fmp_code", "type_mouvement", "m2589_fmr_num_men_enter", "m2589_fmr_num_men_leave"],
    },
    fms: {
      label: { fr: "Enquête de suivi des flux (FMS)", en: "Flow monitoring survey (FMS)" },
      shortName: "FMS",
      requires: ["m0641_fmr_fmp_code", "entretien_possible", "age_repondant", "sexe_repondant"],
    },
  },
  indicators: [
    // ---- register (FMR)
    {
      code: "observed",
      form: "fmr",
      name: { fr: "Voyageurs observés", en: "Observed travellers" },
      unit: TRAVELLERS,
      definition: { kind: "sum", field: HEAD_COUNT },
      display: flow(10, { mapLayer: true, theme: "Flux" }),
    },
    {
      code: "entries",
      form: "fmr",
      name: { fr: "Entrées", en: "Entries" },
      unit: TRAVELLERS,
      definition: movement("entree"),
      classification: { method: "quantile", classes: 5 },
      display: flow(20, { mapLayer: true, theme: "Flux" }),
    },
    {
      code: "exits",
      form: "fmr",
      name: { fr: "Sorties", en: "Exits" },
      unit: TRAVELLERS,
      definition: movement("sortie"),
      classification: { method: "quantile", classes: 5 },
      display: flow(30, { mapLayer: true, theme: "Flux" }),
    },
    {
      code: "transit",
      form: "fmr",
      name: { fr: "Transits", en: "Transits" },
      unit: TRAVELLERS,
      definition: movement("transit"),
      display: flow(40),
    },
    {
      code: "observed_groups",
      form: "fmr",
      name: { fr: "Groupes observés", en: "Observed groups" },
      unit: { fr: "groupes", en: "groups" },
      definition: { kind: "count" },
      display: flow(50, { kpi: false }),
    },
    { code: "fmr_men", form: "fmr", name: { fr: "Hommes", en: "Men" }, unit: TRAVELLERS, definition: people("m2589_fmr_num_men_enter", "m2589_fmr_num_men_leave"), display: flow(60, { kpi: false }) },
    { code: "fmr_women", form: "fmr", name: { fr: "Femmes", en: "Women" }, unit: TRAVELLERS, definition: people("m2590_fmr_num_women_enter", "m2590_fmr_num_women_leave"), display: flow(61, { kpi: false }) },
    { code: "fmr_boys", form: "fmr", name: { fr: "Garçons", en: "Boys" }, unit: TRAVELLERS, definition: people("m2591_fmr_num_boys_enter", "m2591_fmr_num_boys_leave"), display: flow(62, { kpi: false }) },
    { code: "fmr_girls", form: "fmr", name: { fr: "Filles", en: "Girls" }, unit: TRAVELLERS, definition: people("m2592_fmr_num_girls_enter", "m2592_fmr_num_girls_leave"), display: flow(63, { kpi: false }) },
    share("site_transport", "m0646_fmr_mode_transport", 70, { fr: "Moyens de transport", en: "Means of transport" }),
    share("site_origin", "region_provenance", 71, { fr: "Régions de provenance", en: "Regions of origin" }),
    share("site_destination", "region_destination", 72, { fr: "Régions de destination", en: "Regions of destination" }),
    share("origin_country", "pays_provenance", 73, { fr: "Pays de provenance", en: "Countries of origin" }),
    share("destination_country", "pays_destination", 74, { fr: "Pays de destination", en: "Countries of destination" }),

    // ---- survey (FMS)
    {
      code: "interviews",
      form: "fms",
      name: { fr: "Entretiens réalisés", en: "Interviews completed" },
      unit: { fr: "entretiens", en: "interviews" },
      definition: { kind: "count", filter: { op: "eq", field: "entretien_possible", value: "yes" } },
      display: flow(15),
    },
    question("fms_sex", "sexe_repondant", 100, { fr: "Sexe du répondant", en: "Sex of the respondent" }),
    question("fms_age_group", "groupe_age_voyageur", 101, { fr: "Groupe d'âge du voyageur", en: "Age group of the traveller" }),
    question("fms_transport", "m0646_fmr_mode_transport", 102, { fr: "Principal moyen de transport", en: "Main means of transport" }),
    question("fms_nationality", "pays_nationalite", 103, { fr: "Pays de nationalité", en: "Country of nationality" }),
    question("fms_residence", "pays_residence", 104, { fr: "Pays de résidence habituelle", en: "Country of usual residence" }),
    question("fms_next_destination", "pays_prochaine_destination", 105, { fr: "Prochaine destination", en: "Next destination" }),
    question("fms_reason", "raison_1er_deplacement", 106, { fr: "Raison principale du voyage", en: "Main reason for travelling" }),
    question("fms_travelling_with", "voyage_avec", 107, { fr: "Avec qui voyagez-vous ?", en: "Travelling with" }),
    question("fms_trip_frequency", "frequence_trajet", 108, { fr: "Fréquence du trajet", en: "How often the trip is made" }),
    question("fms_mpox_known", "connais_mpox", 120, { fr: "A entendu parler de la variole du singe (Mpox)", en: "Has heard of mpox" }, { type: "yesno", favourable: "up" }),
    question("fms_mpox_source", "entendu_parler", 121, { fr: "Première source d'information sur le Mpox", en: "First source of information on mpox" }),
    question("fms_mpox_symptoms_known", "connaitre_symptome", 122, { fr: "Symptômes du Mpox cités", en: "Mpox symptoms named" }, { type: "multiple" }),
    question("fms_mpox_transmission", "transmission_mpox", 123, { fr: "Mode de transmission cité", en: "Transmission route named" }),
    question("fms_mpox_avoid_contact", "evite_contact_malade", 124, { fr: "Évite le contact rapproché avec des personnes malades", en: "Avoids close contact with sick people" }, { type: "yesno", favourable: "up" }),
    question("fms_mpox_protection", "mesure_protection", 125, { fr: "Utilise des mesures de protection", en: "Uses protective measures" }),
    question("fms_mpox_where_report", "ou_signaler_mpox", 126, { fr: "Sait où signaler des symptômes", en: "Knows where to report symptoms" }, { type: "yesno", favourable: "up" }),
    question("fms_mpox_screening", "presence_depistage", 127, { fr: "Agents de santé ou dépistage présents", en: "Health workers or screening present" }),
    question("fms_mpox_care_place", "ou_aller_malade", 128, { fr: "Où chercher des soins en cas de maladie", en: "Where care would be sought" }),
    question("fms_mpox_fear_report", "peur_signalement", 129, { fr: "Les gens ont peur de signaler des symptômes", en: "People are afraid to report symptoms" }),
    question("fms_mpox_rumours", "rumeur_variole_du_singe", 130, { fr: "Rumeurs sur le Mpox", en: "Rumours about mpox" }),
    question("fms_mpox_stigma", "malade_mpox_stigmatise", 131, { fr: "Les personnes atteintes sont stigmatisées", en: "People with mpox are stigmatised" }),
    question("fms_mpox_messages", "message_prevention", 132, { fr: "A reçu des messages de prévention", en: "Has received prevention messages" }, { type: "yesno", favourable: "up" }),
    question("fms_mpox_trusted_source", "source_information_fiable", 133, { fr: "Source d'information jugée la plus fiable", en: "Most trusted source of information" }),
  ],
  sitePages: {
    entries: "entries",
    exits: "exits",
    observed: "observed",
    origin: "site_origin",
    destination: "site_destination",
    transport: "site_transport",
    ageBands: [
      { key: "adults", label: { fr: "Adultes", en: "Adults" }, female: "fmr_women", male: "fmr_men" },
      { key: "children", label: { fr: "Enfants", en: "Children" }, female: "fmr_girls", male: "fmr_boys" },
    ],
    tables: { transport: { sort: "count" } },
  },
  // The register is filled at the monitoring point and gives the origin as an answer: the place of a record is not the
  // other end of the flow, so no origin-destination arc is drawn from it.
  map: { flows: "none" },
};
