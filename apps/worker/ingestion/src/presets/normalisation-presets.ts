import type { QualityRule } from "@mdp/shared";

/**
 * Correspondence table between question names and normalisation roles, used to propose a `normalisation`
 * configuration for a freshly imported questionnaire (`presets.ts`). This file is data, not logic (ADR-0004): adding a
 * questionnaire means adding an entry, and every proposal stays editable in the console. Names are the XLSForm
 * question names; a bare name resolves to the unique question path bearing it, a `group/name` path is used as is,
 * and `count(...)`, `first(...)`, `sum(...)` are passed through once their arguments are resolved.
 */

export interface NormalisationPreset {
  /** Stable key reported to the console and the journal. */
  key: string;
  label: { fr: string; en: string };
  /** The questionnaire matches when every one of these question names exists (at any depth). */
  requires: string[];
  /** Optional names that raise the confidence when present (reported, not required). */
  hints?: string[];
  subjectKind: "individual" | "household" | "group" | "aggregate";
  /** Candidate names per role, in order of preference; the first one found is used. */
  roles: {
    time?: string[];
    region?: string[];
    district?: string[];
    commune?: string[];
    label?: string[];
    site?: string[];
    geopoint?: string[];
  };
  /** Head count: a single question name, or `sum(a, b, ...)` over several names. */
  countField?: string;
  /** Attribute name -> candidate question names (functions allowed). Aggregated values only. */
  attributes: Record<string, string[]>;
  /** Dimension -> category -> expression (names or `sum(...)`), for a register that counts people by category. */
  breakdowns?: Record<string, Record<string, string>>;
  /** Personal questions never stored (R-NF-15), as bare names: matched at any depth. */
  excludeFields: string[];
  /** Decimals kept on GPS answers; absent: stored as received. */
  geopointPrecision?: number;
  /** Questions counted by the completeness; absent: the required questions of the XLSForm. */
  requiredFields?: string[];
  /** Questions whose answers, with the event date and the place, identify one observation. */
  duplicateKey: string[];
  rules?: QualityRule[];
}

/**
 * DTM questionnaires of the Pandemic Fund programme (IOM Madagascar): the flow monitoring register (FMR, one record
 * per observed group) and the flow monitoring survey (FMS, one record per interviewed traveller). Names come from the
 * XLSForms shared by IOM; placeholder administrative lists (`region`, `district`, ...) are filled from KoBo later.
 */
export const NORMALISATION_PRESETS: NormalisationPreset[] = [
  {
    key: "dtm-fmr",
    label: { fr: "Registre de suivi des flux (FMR)", en: "Flow monitoring register (FMR)" },
    requires: ["m0641_fmr_fmp_code", "type_mouvement", "m2589_fmr_num_men_enter", "m2589_fmr_num_men_leave", "m1855_meta_assessment_date"],
    hints: ["m0646_fmr_mode_transport", "m2551_fmr_nationalities_group", "pays_provenance", "pays_destination"],
    subjectKind: "group",
    roles: {
      time: ["m1855_meta_assessment_date"],
      region: ["m0303_meta_adm1_pcode"],
      district: ["m0304_meta_adm2_pcode"],
      commune: ["m0305_meta_adm3_pcode"],
      site: ["m0641_fmr_fmp_code"],
      geopoint: ["m1650_loc_gps_coords"],
    },
    countField:
      "sum(m2589_fmr_num_men_enter, m2590_fmr_num_women_enter, m2591_fmr_num_boys_enter, m2592_fmr_num_girls_enter, m2589_fmr_num_men_leave, m2590_fmr_num_women_leave, m2591_fmr_num_boys_leave, m2592_fmr_num_girls_leave)",
    attributes: {
      direction: ["type_mouvement"],
      transport: ["m0646_fmr_mode_transport"],
      originCountry: ["pays_provenance"],
      destinationCountry: ["pays_destination"],
      originRegion: ["region_provenance"],
      destinationRegion: ["region_destination"],
    },
    breakdowns: {
      sex: {
        male: "sum(m2589_fmr_num_men_enter, m2591_fmr_num_boys_enter, m2589_fmr_num_men_leave, m2591_fmr_num_boys_leave)",
        female: "sum(m2590_fmr_num_women_enter, m2592_fmr_num_girls_enter, m2590_fmr_num_women_leave, m2592_fmr_num_girls_leave)",
      },
      ageGroup: {
        adult: "sum(m2589_fmr_num_men_enter, m2590_fmr_num_women_enter, m2589_fmr_num_men_leave, m2590_fmr_num_women_leave)",
        child: "sum(m2591_fmr_num_boys_enter, m2592_fmr_num_girls_enter, m2591_fmr_num_boys_leave, m2592_fmr_num_girls_leave)",
      },
      direction: {
        in: "sum(m2589_fmr_num_men_enter, m2590_fmr_num_women_enter, m2591_fmr_num_boys_enter, m2592_fmr_num_girls_enter)",
        out: "sum(m2589_fmr_num_men_leave, m2590_fmr_num_women_leave, m2591_fmr_num_boys_leave, m2592_fmr_num_girls_leave)",
      },
    },
    excludeFields: ["nom_enumerateur", "contact_enumerateur", "info"],
    geopointPrecision: 3,
    duplicateKey: ["m0641_fmr_fmp_code", "type_mouvement", "m0646_fmr_mode_transport", "pays_provenance", "pays_destination"],
    rules: [
      { kind: "range", field: "m2567_fmr_num_nationality", min: 0, max: 50 },
      { kind: "range", field: "m0701_fmr_num_nation_ind", min: 0, max: 100000 },
    ],
  },
  {
    key: "dtm-fms",
    label: { fr: "Enquête de suivi des flux (FMS)", en: "Flow monitoring survey (FMS)" },
    requires: ["m0641_fmr_fmp_code", "entretien_possible", "age_repondant", "sexe_repondant", "m1855_meta_assessment_date"],
    hints: ["famille_repondant", "pays_nationalite", "pays_residence", "connais_mpox"],
    subjectKind: "individual",
    roles: {
      time: ["m1855_meta_assessment_date"],
      region: ["m0303_meta_adm1_pcode"],
      district: ["m0304_meta_adm2_pcode"],
      commune: ["m0305_meta_adm3_pcode"],
      site: ["m0641_fmr_fmp_code"],
      geopoint: ["m1650_loc_gps_coords"],
    },
    attributes: {
      interviewed: ["entretien_possible"],
      sex: ["sexe_repondant", "sexe_voyageur"],
      ageGroup: ["groupe_age_voyageur"],
      direction: ["type_mouvement"],
      transport: ["m0646_fmr_mode_transport"],
      nationality: ["pays_nationalite"],
      residenceCountry: ["pays_residence"],
      nextDestination: ["pays_prochaine_destination"],
      travelReason: ["raison_1er_deplacement"],
      travellingWith: ["voyage_avec"],
      familySize: ["count(famille_repondant)"],
      heardOfMpox: ["connais_mpox"],
    },
    excludeFields: [
      "nom_enumerateur",
      "contact_enumerateur",
      "info",
      // Name, telephone and WhatsApp number of the respondent (questionnaire version 1.0): never stored (R-NF-15).
      "nom_repondant",
      "tel_repondant",
      "whatsapp_repondant",
      "test_vih",
      "date_test_vih",
      "antecedent_sante",
      "antecedent_autre",
      "date_naissance",
    ],
    geopointPrecision: 3,
    duplicateKey: ["m0641_fmr_fmp_code", "age_repondant", "sexe_repondant", "pays_nationalite", "pays_residence", "quitte_residence"],
    rules: [
      { kind: "range", field: "age_repondant", min: 15, max: 110 },
      { kind: "range", field: "nb_membres_famille", min: 0, max: 50 },
    ],
  },
];
