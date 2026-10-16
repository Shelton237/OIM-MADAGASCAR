import type { DerivedSchema } from "./derive";

/**
 * Synthetic KoBo submissions for the DTM questionnaires (FMR register, FMS survey), shaped like the data API output
 * (`_uuid`, `__version__`, `group/question` keys, repeat groups as arrays of items keyed by full path). Used by the
 * ingestion tests and by demonstration data. Every value is generated from a seed: nothing comes from a real
 * submission, and names of people are never produced (enumerators are codes of the form's own list).
 *
 * The generator reads the questionnaire structure (paths, choice lists) from the derived schema, so it follows the
 * imported XLSForm rather than a copy of it; only the handful of question names it needs are known here.
 */

export interface SyntheticOptions {
  /** `_xform_id_string` and the asset the submissions belong to. */
  assetUid: string;
  /** `__version__` of the submissions (the KoBo version uid, or the imported XLSForm version id). */
  version: string;
  count: number;
  /** Deterministic output for a given seed. */
  seed?: number;
  /** First day of the period (UTC midnight is fine); submissions spread over `days` days. */
  from?: Date;
  days?: number;
  /** Site codes to draw from; defaults to the `nom_fmp` list of the form. */
  siteCodes?: string[];
  /** Enumerator codes to draw from; defaults to the `enumerateur` list of the form. */
  enumerators?: string[];
}

/** Small deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(r: () => number, list: readonly T[]): T => list[Math.floor(r() * list.length)] as T;
const int = (r: () => number, min: number, max: number) => min + Math.floor(r() * (max - min + 1));
const hex = (r: () => number, n: number) => Array.from({ length: n }, () => "0123456789abcdef"[Math.floor(r() * 16)]).join("");
/** RFC 4122 shaped uuid from the generator (version nibble 4). */
export const syntheticUuid = (r: () => number) => `${hex(r, 8)}-${hex(r, 4)}-4${hex(r, 3)}-a${hex(r, 3)}-${hex(r, 12)}`;

/** Path of the unique question with that name; the name itself when the schema does not have it (flat payload). */
export function pathOf(schema: DerivedSchema, name: string): string {
  const hits = schema.fields.filter((f) => f.name === name);
  return hits.length === 1 ? (hits[0] as { path: string }).path : name;
}

function choicesOf(schema: DerivedSchema, listName: string, fallback: string[]): string[] {
  const names = schema.choices.filter((c) => c.listName === listName).map((c) => c.name);
  return names.length ? names : fallback;
}

/** Positions (about 100 m apart) around the monitoring points, by site code; unknown codes get a default position. */
const SITE_POSITIONS: Record<string, [number, number]> = {
  port_intl: [-15.717, 46.313], port_be: [-15.717, 46.313], quai_orange: [-15.721, 46.316], parckage_aranta: [-15.712, 46.335],
  aeroport_mjn: [-15.667, 46.351], mjn_aeroport: [-15.667, 46.351], parckage_sanfily: [-23.354, 43.667], parckage_tsongobory: [-23.346, 43.678],
  tle_aeroport: [-23.383, 43.728], port_laka: [-23.358, 43.657],
};
/** Administrative chain of each site (public reference names, as the KoBo external list stores them). */
const SITE_ADMIN: Record<string, { region: string; district: string; commune: string }> = {
  port_intl: { region: "Boeny", district: "Mahajanga I", commune: "Mahajanga" },
  port_be: { region: "Boeny", district: "Mahajanga I", commune: "Mahajanga" },
  quai_orange: { region: "Boeny", district: "Mahajanga I", commune: "Mahajanga" },
  parckage_aranta: { region: "Boeny", district: "Mahajanga I", commune: "Mahajanga" },
  aeroport_mjn: { region: "Boeny", district: "Mahajanga II", commune: "Belobaka" },
  mjn_aeroport: { region: "Boeny", district: "Mahajanga II", commune: "Belobaka" },
  parckage_sanfily: { region: "Atsimo Andrefana", district: "Toliara I", commune: "Toliara" },
  parckage_tsongobory: { region: "Atsimo Andrefana", district: "Toliara I", commune: "Toliara" },
  tle_aeroport: { region: "Atsimo Andrefana", district: "Toliara II", commune: "Mitsinjo Betanimena" },
  port_laka: { region: "Atsimo Andrefana", district: "Toliara I", commune: "Toliara" },
};

interface Base {
  r: () => number;
  i: number;
  at: Date;
  site: string;
  enumerator: string;
  uuid: string;
}

function envelope(opts: SyntheticOptions, b: Base, body: Record<string, unknown>): Record<string, unknown> {
  const [lat, lon] = SITE_POSITIONS[b.site] ?? [-18.9, 47.5];
  const jitter = () => (b.r() - 0.5) * 0.002;
  const t = b.at.toISOString().slice(0, 19);
  return {
    _id: 100_000 + b.i,
    _uuid: b.uuid,
    "meta/instanceID": `uuid:${b.uuid}`,
    _xform_id_string: opts.assetUid,
    __version__: opts.version,
    _submission_time: t,
    // The KoBo account that sent the record (a shared collection account), not the enumerator question.
    _submitted_by: "dtm_collect",
    _status: "submitted_via_web",
    _validation_status: {},
    _geolocation: [Number((lat + jitter()).toFixed(5)), Number((lon + jitter()).toFixed(5))],
    _attachments: [],
    _tags: [],
    _notes: [],
    ...body,
  };
}

function* bases(schema: DerivedSchema, opts: SyntheticOptions): Generator<Base> {
  const r = rng(opts.seed ?? 42);
  const from = opts.from ?? new Date(Date.UTC(2026, 2, 2));
  const days = opts.days ?? 28;
  const sites = opts.siteCodes ?? choicesOf(schema, "nom_fmp", ["port_intl"]);
  const enumerators = opts.enumerators ?? choicesOf(schema, "enumerateur", ["enum_01"]);
  for (let i = 0; i < opts.count; i++) {
    const day = int(r, 0, days - 1);
    const at = new Date(from.getTime() + day * 86_400_000 + int(r, 6 * 60, 17 * 60) * 60_000 + i * 1000);
    yield { r, i, at, site: pick(r, sites), enumerator: pick(r, enumerators), uuid: syntheticUuid(r) };
  }
}

const dateOf = (at: Date) => at.toISOString().slice(0, 10);

/** Flow monitoring register: one record per observed group, counted by sex and age for one direction. */
export function syntheticFmrSubmissions(schema: DerivedSchema, opts: SyntheticOptions): Record<string, unknown>[] {
  const p = (name: string) => pathOf(schema, name);
  const transports = choicesOf(schema, "transport_types", ["bus", "boat", "foot"]);
  const nationalities = choicesOf(schema, "nationalities", ["madagascar", "comoros", "france"]).filter((n) => !["dnk", "pnta", "add_list"].includes(n));
  const out: Record<string, unknown>[] = [];
  for (const b of bases(schema, opts)) {
    const r = b.r;
    const admin = SITE_ADMIN[b.site] ?? { region: "Boeny", district: "Mahajanga I", commune: "Mahajanga" };
    const direction = pick(r, ["entree", "entree", "sortie", "transit"]);
    const men = int(r, 0, 12);
    const women = int(r, 0, 10);
    const boys = int(r, 0, 4);
    const girls = int(r, 0, 4);
    const total = men + women + boys + girls;
    const suffix = direction === "entree" ? "enter" : "leave";
    const nat = pick(r, nationalities);
    const body: Record<string, unknown> = {
      [p("m2682_meta_date_auto")]: new Date(b.at.getTime() - 20 * 60_000).toISOString(),
      [p("m1650_loc_gps_coords")]: `${(SITE_POSITIONS[b.site]?.[0] ?? -18.9).toFixed(6)} ${(SITE_POSITIONS[b.site]?.[1] ?? 47.5).toFixed(6)} 8.0 4.0`,
      [p("m1855_meta_assessment_date")]: dateOf(b.at),
      [p("m0641_fmr_fmp_code")]: b.site,
      [p("nom_enumerateur")]: b.enumerator,
      [p("m3085_ki_consent")]: "yes",
      [p("m0303_meta_adm1_pcode")]: admin.region,
      [p("m0304_meta_adm2_pcode")]: admin.district,
      [p("m0305_meta_adm3_pcode")]: admin.commune,
      [p("m0305_meta_adm4_pcode")]: `Fokontany ${int(r, 1, 9)}`,
      [p("m0646_fmr_mode_transport")]: pick(r, transports),
      [p("m2567_fmr_num_nationality")]: 1,
      [p("m0701_fmr_num_nation_ind")]: total,
      [p("type_mouvement")]: direction,
      [p(`m2589_fmr_num_men_${suffix}`)]: men,
      [p(`m2590_fmr_num_women_${suffix}`)]: women,
      [p(`m2591_fmr_num_boys_${suffix}`)]: boys,
      [p(`m2592_fmr_num_girls_${suffix}`)]: girls,
      [p(direction === "entree" ? "nb_personnes_saisie" : "nb_personnes_saisie_sortie")]: String(total),
      [p("m2551_fmr_nationalities_group")]: nat,
      [p("pays_provenance")]: direction === "entree" ? nat : "madagascar",
      [p("pays_destination")]: direction === "entree" ? "madagascar" : nat,
    };
    if (body[p("pays_provenance")] === "madagascar") {
      body[p("region_provenance")] = pick(r, ["Analamanga", "Boeny", "Atsimo Andrefana", "Diana"]);
    }
    if (body[p("pays_destination")] === "madagascar") {
      body[p("region_destination")] = pick(r, ["Analamanga", "Boeny", "Atsimo Andrefana", "Atsinanana"]);
    }
    out.push(envelope(opts, b, body));
  }
  return out;
}

/** Flow monitoring survey: one record per approached traveller, with a family repeat and the health and Mpox sections. */
export function syntheticFmsSubmissions(schema: DerivedSchema, opts: SyntheticOptions): Record<string, unknown>[] {
  const p = (name: string) => pathOf(schema, name);
  const transports = choicesOf(schema, "moyen_transport", ["taxi_brousse", "bateau", "pied"]);
  const countries = choicesOf(schema, "pays", ["madagascar", "comoros", "france"]).filter((c) => c !== "autre_pays");
  const reasons = choicesOf(schema, "raison_deplacement", ["travail", "etude", "rejoindre_famille"]);
  const repeatPath = p("famille_repondant");
  const out: Record<string, unknown>[] = [];
  for (const b of bases(schema, opts)) {
    const r = b.r;
    const admin = SITE_ADMIN[b.site] ?? { region: "Boeny", district: "Mahajanga I", commune: "Mahajanga" };
    const consent = r() < 0.92 ? "yes" : "no";
    const interviewed = consent === "yes" && r() < 0.85 ? "yes" : "no";
    const direction = pick(r, ["entree", "entree", "sortie", "transit"]);
    const body: Record<string, unknown> = {
      [p("m2682_meta_date_auto")]: new Date(b.at.getTime() - 25 * 60_000).toISOString(),
      [p("nom_enumerateur")]: b.enumerator,
      [p("m0641_fmr_fmp_code")]: b.site,
      [p("m3085_ki_consent")]: consent,
      [p("m1650_loc_gps_coords")]: `${(SITE_POSITIONS[b.site]?.[0] ?? -18.9).toFixed(6)} ${(SITE_POSITIONS[b.site]?.[1] ?? 47.5).toFixed(6)} 8.0 4.0`,
      [p("m1855_meta_assessment_date")]: dateOf(b.at),
      // Personal data of the enumerator: present in the payload as KoBo sends it, removed by the exclusion (R-NF-15).
      [p("contact_enumerateur")]: `03${int(r, 2, 4)}${String(int(r, 0, 9_999_999)).padStart(7, "0")}`,
      [p("sexe_enumerateur")]: pick(r, ["homme", "femme"]),
    };
    if (consent === "yes") {
      Object.assign(body, {
        [p("m0303_meta_adm1_pcode")]: admin.region,
        [p("m0304_meta_adm2_pcode")]: admin.district,
        [p("m0305_meta_adm3_pcode")]: admin.commune,
        [p("m0305_meta_adm4_pcode")]: `Fokontany ${int(r, 1, 9)}`,
        [p("emplacement_point_observation")]: pick(r, choicesOf(schema, "emplacement_point_observation", ["aeroport"])),
        [p("type_mouvement")]: direction,
        [p("m0646_fmr_mode_transport")]: pick(r, transports),
        [p("entretien_possible")]: interviewed,
      });
    }
    if (consent === "no" || interviewed === "no") {
      Object.assign(body, {
        [p("groupe_age_voyageur")]: pick(r, ["0_17", "18_plus", "18_plus"]),
        [p("sexe_voyageur")]: pick(r, ["homme", "femme"]),
        [p("langue_voyageur")]: pick(r, ["malagasy", "francais"]),
      });
      if (consent === "yes") body[p("entretien_imp_raison")] = pick(r, choicesOf(schema, "entretien_impossible", ["refuse_repondre"]));
    }
    if (consent === "yes" && interviewed === "yes") {
      const age = int(r, 15, 72);
      const residence = r() < 0.8 ? "madagascar" : pick(r, countries);
      const members = r() < 0.4 ? int(r, 1, 4) : 0;
      const items = Array.from({ length: members }, () => ({
        [`${repeatPath}/lien_repondant`]: pick(r, choicesOf(schema, "lien_repondant", ["mari_epouse", "fils_alliance"])),
        [`${repeatPath}/age_lien_repondant`]: int(r, 1, 70),
        [`${repeatPath}/sexe_lien_repondant`]: pick(r, ["homme", "femme"]),
      }));
      Object.assign(body, {
        [p("age_repondant")]: age,
        [p("sexe_repondant")]: pick(r, ["homme", "femme", "homme", "femme", "autre_designation"]),
        [p("pays_naissance")]: residence,
        [p("pays_nationalite")]: residence,
        [p("pays_residence")]: residence,
        [p("arrive_pays_residence")]: `${2026 - int(r, 1, age - 1)}-01-15`,
        [p("pays_prochaine_destination")]: r() < 0.85 ? "madagascar" : pick(r, countries),
        [p("prochaine_destination_finale")]: pick(r, ["yes", "yes", "no"]),
        [p("raison_1er_deplacement")]: pick(r, reasons),
        [p("raison_2e_deplacement")]: pick(r, reasons),
        [p("raison_1er_deplacement_retour")]: pick(r, reasons),
        [p("raison_2e_deplacement_retour")]: pick(r, reasons),
        [p("eloignement_residence")]: pick(r, ["moins_3mois", "3_a_12mois", "1_a_2ans"]),
        [p("pays_retour")]: pick(r, countries),
        [p("reste_pays_destination")]: pick(r, ["moins_3mois", "3_a_12mois", "plus_5ans"]),
        [p("trajet_effectue")]: pick(r, ["1_fois", "2_fois", "plus_2fois"]),
        [p("continuer_enquete")]: "1",
        [p("voyage_avec")]: members ? "avec_parente" : pick(r, ["seul", "avec_amis", "sans_parente"]),
        [p("nb_membres_famille")]: members,
        [p("statut_matrimonial")]: pick(r, ["celibataire", "marie", "union_libre", "veuf"]),
        [p("niveau_education")]: pick(r, ["epp", "secondaire", "universitaire", "sans_education"]),
        [p("activite_principal")]: pick(r, ["employe", "travailleur_ind", "retraite"]),
        [p("voyage_avec_animal")]: r() < 0.1 ? "yes" : "no",
        [p("quitte_residence")]: dateOf(new Date(b.at.getTime() - int(r, 1, 30) * 86_400_000)),
        [p("liste_pays_transit")]: residence,
        [p("principaux_lieux_transit")]: "Trajet direct",
        [p("sollicite_soins_sante")]: pick(r, ["yes", "no", "no"]),
        [p("proche_pays_destination")]: pick(r, ["premiere_ligne", "pas_premiere_ligne", "non"]),
        [p("carnet_vaccination")]: pick(r, ["yes", "no"]),
        // Health answers present as sent by KoBo; the FMS preset excludes the sensitive ones before storage.
        [p("test_vih")]: pick(r, ["yes", "no"]),
        [p("antecedent_sante")]: pick(r, ["antecedent_palu", "antecedent_aucun", "antecedent_ira"]),
        [p("episode_toux")]: pick(r, ["yes", "no", "no"]),
        [p("vaccin_pris_12ms")]: pick(r, ["covid", "vaccin_aucun", "polio"]),
        [p("dort_moustiquaire")]: pick(r, ["yes", "yes_but", "no"]),
        [p("connais_mpox")]: pick(r, ["yes", "yes", "no"]),
        [p("etait_en_contact")]: pick(r, ["oui", "non", "pas_sur"]),
        [p("en_contact_pers_malade")]: pick(r, ["non", "non", "pas_sur"]),
        [p("chasseur")]: pick(r, ["yes", "no", "no"]),
        [p("symptomes_present")]: pick(r, ["s_aucun", "s_aucun", "s_fievre"]),
        [p("evite_contact_malade")]: pick(r, ["oui_regulierement", "oui_parfois", "non"]),
        [p("mesure_protection")]: pick(r, ["yes", "no"]),
        [p("autre_mesure_protection")]: pick(r, ["oui_regulierement", "oui_parfois"]),
        [p("presence_depistage")]: pick(r, ["oui", "non", "ne_sait_pas"]),
        [p("ou_aller_malade")]: pick(r, ["centre_sante", "guerisseur", "nulle_part"]),
        [p("peur_signalement")]: pick(r, ["oui", "non", "ne_sait_pas"]),
        [p("rumeur_variole_du_singe")]: pick(r, ["yes", "no"]),
        [p("malade_mpox_stigmatise")]: pick(r, ["yes", "no"]),
        [p("message_prevention")]: pick(r, ["yes", "no"]),
        [p("source_information_fiable")]: pick(r, ["radio", "centre_sante", "asc"]),
      });
      if (body[p("test_vih")] === "yes") body[p("date_test_vih")] = dateOf(new Date(b.at.getTime() - int(r, 30, 400) * 86_400_000));
      if (members) body[repeatPath] = items;
      if (r() < 0.3) body[p("info")] = "Remarque de test";
    }
    out.push(envelope(opts, b, body));
  }
  return out;
}
