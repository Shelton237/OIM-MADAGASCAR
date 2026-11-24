// Builds seed/metadata.json, the SYNTHETIC metadata of the DHIS2 laboratory (format of POST /api/metadata).
//
//   node deploy/lab/dhis2/seed/generate-metadata.mjs           # writes metadata.json
//   node deploy/lab/dhis2/seed/generate-metadata.mjs --check   # exits 1 if metadata.json is not up to date
//
// The organisation unit codes are the codes of the demonstration data set (packages/db/scripts/demo/dataset.ts,
// `unitCode()` and SITE_SPECS) and the data element codes are the demonstration indicator codes
// (packages/db/scripts/demo/config.ts), so that the platform's correspondences can be built by code. Every identifier
// (uid) is FICTITIOUS, derived by labUid() from a stable key: it has no relation to any national DHIS2 instance.

import { readFileSync, writeFileSync } from "node:fs";
import { labUid, METADATA_FILE, SERVICE_USERNAME } from "./lib.mjs";

// --- copy of the demonstration geography (keep in sync; the laboratory test checks every demo district exists here)
const REGION_NAMES = [
  "Diana", "Sava", "Analanjirofo", "Sofia", "Boeny", "Melaky", "Betsiboka", "Alaotra-Mangoro", "Analamanga", "Atsinanana",
  "Bongolava", "Itasy", "Vakinankaratra", "Menabe", "Amoron'i Mania", "Vatovavy", "Haute Matsiatra", "Atsimo-Atsinanana",
  "Ihorombe", "Atsimo-Andrefana", "Anosy", "Androy",
];
const ABROAD_NAME = "Autres pays";
const DISTRICTS = [
  ["Mahajanga I", "Boeny"], ["Mahajanga II", "Boeny"], ["Marovoay", "Boeny"], ["Mitsinjo", "Boeny"], ["Soalala", "Boeny"],
  ["Ambato-Boeny", "Boeny"], ["Antananarivo Renivohitra", "Analamanga"], ["Antsiranana I", "Diana"], ["Nosy Be", "Diana"],
];
const SITES = [
  ["DEMO-MGJ-AEROPORT", "Aéroport"], ["DEMO-MGJ-ARANTA", "Parcage Aranta"], ["DEMO-MGJ-PORTBE", "Port Be"], ["DEMO-MGJ-QUAIORANGE", "Quai Orange"],
];
const SITES_PARENT = "Mahajanga I";

// --- demonstration indicators exported as aggregate counts (one value per unit and period, default category combo)
const INDICATORS = [
  ["entries", "Entrées", "Entries"],
  ["exits", "Sorties", "Exits"],
  ["observed", "Voyageurs observés", "Observed travellers"],
  ["interviews", "Entretiens réalisés", "Interviews completed"],
];

/** Same rule as unitCode() of the demonstration data set: MG-<NAME IN UPPER CASE WITHOUT ACCENTS>. */
export function unitCode(name) {
  return `MG-${name.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`;
}

export const ROOT_CODE = "MG";
export const DATASET_CODE = "LAB_DS_FLOWS";
export const LOCKED_DATASET_CODE = "LAB_DS_LOCKED";
const OPENING = "2020-01-01";
const LAB = "[LABO]";

export function buildMetadata() {
  const ou = (code, name, parentCode, level) => ({
    id: labUid(`ou:${code}`),
    code,
    name: `${name} ${LAB}`.slice(0, 230),
    shortName: `${name} ${LAB}`.slice(0, 50),
    openingDate: OPENING,
    ...(parentCode ? { parent: { id: labUid(`ou:${parentCode}`) } } : {}),
    description: `Synthetic laboratory unit (level ${level}); fictitious identifier.`,
  });
  const regions = [...REGION_NAMES, ABROAD_NAME].map((n) => ou(unitCode(n), n, ROOT_CODE, 2));
  const districts = DISTRICTS.map(([n, r]) => ou(unitCode(n), n, unitCode(r), 3));
  const sites = SITES.map(([code, n]) => ou(code, n, unitCode(SITES_PARENT), 4));
  const root = ou(ROOT_CODE, "Madagascar (laboratoire synthétique)", null, 1);
  const units = [root, ...regions, ...districts, ...sites];

  // Two element sets: the locked data set gets its own copies (code "locked_<indicator>"), so the refusal of a locked
  // period is tested independently of the open data set.
  const element = (code, fr, en, prefix = "") => ({
    id: labUid(`de:${prefix}${code}`),
    code: `${prefix}${code}`,
    name: `MDP LAB - ${fr}${prefix ? " (verrouillé)" : ""}`,
    shortName: `MDP LAB - ${fr}${prefix ? " (verr.)" : ""}`.slice(0, 50),
    formName: fr,
    description: `Synthetic laboratory data element for the platform indicator "${code}" (${en})${prefix ? ", locked data set only" : ""}.`,
    domainType: "AGGREGATE",
    valueType: "INTEGER_ZERO_OR_POSITIVE",
    aggregationType: "SUM",
    // Zero is a real count: stored and read back like any other value.
    zeroIsSignificant: true,
  });
  const openElements = INDICATORS.map(([code, fr, en]) => element(code, fr, en));
  const lockedElements = INDICATORS.map(([code, fr, en]) => element(code, fr, en, "locked_"));
  const dataElements = [...openElements, ...lockedElements];

  const groupId = labUid("ug:import");
  const roleId = labUid("ur:import");
  const userId = labUid(`u:${SERVICE_USERNAME}`);
  // Metadata read, data read and write for the import group only; nothing public.
  const sharing = { public: "--------", external: false, users: {}, userGroups: { [groupId]: { id: groupId, access: "r-rw----" } } };
  const dataSet = (code, name, expiryDays, description, members) => {
    const id = labUid(`ds:${code}`);
    return {
      id,
      code,
      name,
      shortName: name.slice(0, 50),
      description,
      periodType: "Monthly",
      expiryDays,
      openFuturePeriods: 0,
      timelyDays: 15,
      dataSetElements: members.map((d) => ({ dataSet: { id }, dataElement: { id: d.id } })),
      organisationUnits: units.filter((u) => u.code !== ROOT_CODE).map((u) => ({ id: u.id })),
      sharing,
    };
  };

  return {
    _laboratory: {
      notice:
        "SYNTHETIC laboratory metadata for the MDP DHIS2 laboratory (deploy/lab/dhis2). Every uid is FICTITIOUS (labUid in seed/lib.mjs). Never import into a national or partner instance. Generated by seed/generate-metadata.mjs: do not edit by hand.",
    },
    organisationUnitLevels: [
      ["Pays (labo)", 1], ["Région (labo)", 2], ["District (labo)", 3], ["Point de suivi (labo)", 4],
    ].map(([name, level]) => ({ id: labUid(`oul:${level}`), name, level })),
    organisationUnits: units,
    dataElements,
    dataSets: [
      dataSet(DATASET_CODE, "MDP LAB - Flux de mobilité (mensuel)", 0, "Open laboratory data set: no expiry, monthly periods.", openElements),
      dataSet(LOCKED_DATASET_CODE, "MDP LAB - Flux verrouillés (expirés)", 1, "Laboratory data set whose periods expire one day after their end: tests the refusal of a locked period.", lockedElements),
    ],
    userRoles: [
      {
        id: roleId,
        name: "MDP LAB - Import agrégé",
        description: "Minimal rights of the platform's import account in the laboratory.",
        authorities: ["F_DATAVALUE_ADD", "F_DATAVALUE_DELETE"],
      },
    ],
    users: [
      {
        id: userId,
        username: SERVICE_USERNAME,
        password: "__SERVICE_PASSWORD__",
        firstName: "Service",
        surname: "Import MDP (labo)",
        userRoles: [{ id: roleId }],
        organisationUnits: [{ id: root.id }],
        dataViewOrganisationUnits: [{ id: root.id }],
      },
    ],
    userGroups: [{ id: groupId, code: "LAB_UG_IMPORT", name: "MDP LAB - Service import", users: [{ id: userId }] }],
  };
}

export function render() {
  return `${JSON.stringify(buildMetadata(), null, 2)}\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const next = render();
  if (process.argv.includes("--check")) {
    const current = readFileSync(METADATA_FILE, "utf8");
    if (current !== next) {
      console.error("metadata.json is out of date: run node deploy/lab/dhis2/seed/generate-metadata.mjs");
      process.exit(1);
    }
    console.log("metadata.json is up to date");
  } else {
    writeFileSync(METADATA_FILE, next);
    console.log(`wrote ${METADATA_FILE}`);
  }
}
