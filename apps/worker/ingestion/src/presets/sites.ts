import type { CreateSiteInput } from "@mdp/shared";

/**
 * Bundled sets of monitoring sites an administrator can load in one action (`POST /sites/import { preset }`), then
 * correct in the console. Reference data, not logic (ADR-0004): coordinates are approximate public positions of the
 * places (about 100 m), to be refined with IOM's own list; aliases are the codes and labels used by the KoBo forms
 * (`nom_fmp` lists), which differ from one form to the other, so that `place.siteField` resolves whatever the form.
 */

export interface SitePreset {
  key: string;
  label: { fr: string; en: string };
  sites: CreateSiteInput[];
}

const site = (
  code: string,
  name: string,
  type: CreateSiteInput["type"],
  latitude: number,
  longitude: number,
  aliases: string[],
): CreateSiteInput => ({ code, name, type, latitude, longitude, aliases, unitId: null, iomCode: null, dhis2OrgUnitId: null });

export const SITE_PRESETS: SitePreset[] = [
  {
    key: "dtm-fmp-madagascar",
    label: { fr: "Points de suivi des flux DTM (Mahajanga, Toliara)", en: "DTM flow monitoring points (Mahajanga, Toliara)" },
    sites: [
      // ---- Mahajanga (Boeny)
      site("mjn_port_be", "Port International (Port Be) - Mahajanga", "point_of_entry", -15.717, 46.313, [
        "port_intl", "port_be", "mjn_port", "Port International (Port Be) - Majunga", "International Port", "Port Be",
      ]),
      site("mjn_quai_orange", "Quai Orange - Mahajanga", "flow_monitoring_point", -15.721, 46.316, [
        "quai_orange", "Quai Orange - Majunga", "Quai des \"Botry\"", "Quai Orange",
      ]),
      site("mjn_parcage_aranta", "Gare routière Aranta - Mahajanga", "flow_monitoring_point", -15.712, 46.335, [
        "parckage_aranta", "mjn_aranta", "Parckage Aranta - Majunga", "Parcage Aranta - Majunga", "Gare routière Aranta", "Parcage Aranta",
      ]),
      site("mjn_aeroport", "Aéroport Philibert Tsiranana (Amborovy) - Mahajanga", "point_of_entry", -15.667, 46.351, [
        "aeroport_mjn", "mjn_aeroport", "Aéroport Philbert Tsiranana - Majunga", "Aéroport de Majunga", "Aéroport de Mahajanga",
      ]),
      // ---- Toliara (Atsimo-Andrefana)
      site("tle_parcage_sanfily", "Stationnement Sanfily - Toliara", "flow_monitoring_point", -23.354, 43.667, [
        "parckage_sanfily", "Parcage Sanfily", "Sanfily",
      ]),
      site("tle_parcage_tsongobory", "Stationnement Tsongobory - Toliara", "flow_monitoring_point", -23.346, 43.678, [
        "parckage_tsongobory", "Parcage Tsongobory", "Tsongobory",
      ]),
      site("tle_aeroport", "Aéroport de Toliara", "point_of_entry", -23.383, 43.728, ["tle_aeroport", "Aéroport Toliara", "Aéroport de Tuléar"]),
      site("tle_port_laka", "Seranan-daka - Toliara", "point_of_entry", -23.358, 43.657, ["port_laka", "Seranan-daka", "Port de Toliara", "Port Laka"]),
    ],
  },
];
