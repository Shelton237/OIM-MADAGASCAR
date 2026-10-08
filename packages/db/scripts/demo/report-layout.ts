/**
 * Layout of the narrative report of the demonstration project (settings.reports.layout), the ten sections of
 * docs/design/mockups/rapports.png. It is configuration: sections, their state, texts with {tokens}, and how each token is
 * computed from the indicators of the project (schema `reportLayoutSchema`, apps/worker/integrations/src/reports/layout.ts).
 * No figure is written here: every number of the report comes from the aggregates at generation time.
 */

const SITES = [
  { code: "DEMO-MGJ-AEROPORT", short: "Aéroport", locative: "à l'aéroport", title: "Aéroport Philbert Tsiranana", heading: "Aéroport Philbert Tsiranana", key: "fmp_aeroport" },
  { code: "DEMO-MGJ-ARANTA", short: "Parcage Aranta", locative: "au Parcage Aranta", title: "Parcage Aranta", heading: "Parcage Aranta", key: "fmp_aranta" },
  { code: "DEMO-MGJ-PORTBE", short: "Port Be", locative: "au Port Be", title: "Port international", heading: "Port international (Port Be)", key: "fmp_portbe" },
  { code: "DEMO-MGJ-QUAIORANGE", short: "Quai Orange", locative: "au Quai Orange", title: "Quai Orange", heading: "Quai Orange", key: "fmp_quaiorange" },
] as const;

const fmpSection = (s: (typeof SITES)[number]) => ({
  key: s.key,
  title: `Profil FMP - ${s.title}`,
  state: "generated" as const,
  site: s.code,
  ai: true,
  values: {
    site_label: { kind: "siteText" as const, site: s.code, field: "description" as const },
    entries_share: { kind: "ratio" as const, numerator: { indicator: "entries" }, parts: [{ indicator: "entries" }, { indicator: "exits" }], unit: "pour cent" as const, decimals: 0 },
    exits_share: { kind: "ratio" as const, numerator: { indicator: "exits" }, parts: [{ indicator: "entries" }, { indicator: "exits" }], unit: "pour cent" as const, decimals: 0 },
    origins: { kind: "categories" as const, indicator: "site_origin", limit: 5, shareOf: "listed" as const, decimals: 0 },
  },
  blocks: [
    { type: "heading" as const, text: `Profils des voyageurs et tendances de flux : ${s.heading}` },
    { type: "paragraph" as const, text: "**Présentation du FMP :** {site_label}" },
    { type: "paragraph" as const, text: "Les flux entrants ont représenté {entries_share} des mouvements observés dans le cadre de ce FMP, tandis que les flux sortants représentaient {exits_share}." },
    { type: "paragraph" as const, text: "Durant la même période, les principales régions de départ des voyageurs étaient {origins}." },
    { type: "line" as const, caption: "Flux enregistrés au point d'entrée", indicators: ["entries", "exits"] },
  ],
});

export function demoReportLayout() {
  return {
    runningTitle: "Madagascar - Tableau de bord du suivi des mouvements de population",
    sites: SITES.map(({ code, short, locative }) => ({ code, short, locative })),
    sections: [
      {
        key: "overview",
        title: "Aperçu",
        state: "generated" as const,
        ai: true,
        values: {
          period: { kind: "period" as const, pattern: "entre le {from} et le {to}" },
          points: { kind: "scalar" as const, indicator: "active_points", format: "words" as const, decimals: 0, suffix: " points d'entrée" },
          observed: { kind: "scalar" as const, indicator: "observed", format: "int" as const, decimals: 0, suffix: " voyageurs" },
          interviews: { kind: "scalar" as const, indicator: "interviews", format: "int" as const, decimals: 0, suffix: " personnes" },
        },
        blocks: [
          { type: "heading" as const, text: "Aperçu" },
          {
            type: "paragraph" as const,
            text: "Le suivi des flux de populations est mis en œuvre à travers deux outils : l'enregistrement des flux (Flow Monitoring Registry, FMR) et les enquêtes individuelles (Flow Monitoring Survey, FMS).",
          },
          {
            type: "paragraph" as const,
            text: "Des évaluations ont été menées {period} à {points} au sein de la municipalité urbaine de Mahajanga, région Boeny. Au cours de cet exercice, {observed} ont été observés parmi lesquels {interviews} ont été interrogées à l'aéroport Philbert Tsiranana, au Parcage Aranta, au port international et au quai Orange.",
          },
          { type: "line" as const, caption: "Figure 1 - Flux enregistrés aux différents points d'entrée", indicators: ["entries", "exits"] },
          { type: "paragraph" as const, text: "Les passages surlignés sont calculés par la plateforme à partir des données du projet ; le reste provient du modèle de document OIM.", tone: "muted" as const },
        ],
      },
      ...SITES.map(fmpSection),
      {
        key: "sociodemographic",
        title: "Profil socio-démographique",
        state: "generated" as const,
        ai: true,
        values: {
          interviews: { kind: "scalar" as const, indicator: "interviews", format: "int" as const, decimals: 0, suffix: " entretiens" },
          boeny: { kind: "unitShare" as const, indicator: "entries", unit: "MG-BOENY", decimals: 2 },
          mahajanga: { kind: "unitShare" as const, indicator: "entries", unit: "MG-MAHAJANGA-I", decimals: 2 },
          mitsinjo: { kind: "unitShare" as const, indicator: "entries", unit: "MG-MITSINJO", decimals: 2 },
        },
        blocks: [
          { type: "heading" as const, text: "Profil socio-démographique" },
          {
            type: "paragraph" as const,
            text: "Au total, {interviews} ont été menés, {boeny} des mouvements entrants provenant principalement de la région Boeny, dont {mahajanga} du district de Mahajanga I et {mitsinjo} de Mitsinjo.",
          },
          { type: "bars" as const, caption: "Figure 7 - Raison du voyage", source: { kind: "categories" as const, indicator: "travel_reason", limit: 6, decimals: 0 } },
        ],
      },
      {
        key: "health",
        title: "Profil santé",
        state: "generated" as const,
        ai: true,
        values: {
          social: { kind: "categoryShare" as const, indicator: "info_channel", category: "social_media", decimals: 0 },
          tv: { kind: "categoryShare" as const, indicator: "info_channel", category: "television", decimals: 0 },
          contact: { kind: "categoryShare" as const, indicator: "transmission_knowledge", category: "direct_contact", decimals: 0 },
          reporting: { kind: "categoryShare" as const, indicator: "aware_reporting", category: "yes", decimals: 0 },
        },
        blocks: [
          { type: "heading" as const, text: "Profil santé" },
          {
            type: "paragraph" as const,
            text: "Le principal canal d'information sur le Mpox demeure les réseaux sociaux ({social}), devant la télévision ({tv}). {contact} des répondants identifient correctement le contact direct comme mode de transmission. Seuls {reporting} connaissent le mécanisme de signalement.",
          },
          { type: "bars" as const, caption: "Figure 10 - Canal d'information sur le Mpox", source: { kind: "categories" as const, indicator: "info_channel", limit: 6, decimals: 0 } },
        ],
      },
      {
        key: "health_by_fmp",
        title: "Profil santé par FMP",
        state: "generated" as const,
        ai: true,
        values: {
          per_site: { kind: "siteShares" as const, indicator: "transmission_knowledge", category: "direct_contact", decimals: 0 },
        },
        blocks: [
          { type: "heading" as const, text: "Profil de santé pour chaque FMP" },
          {
            type: "paragraph" as const,
            text: "Part des répondants citant le contact direct comme mode de transmission, point par point : {per_site}.",
          },
          { type: "bars" as const, caption: "Contact direct cité comme mode de transmission, par point", source: { kind: "siteShares" as const, indicator: "transmission_knowledge", category: "direct_contact", decimals: 0 } },
        ],
      },
      {
        key: "methodology",
        title: "Méthodologie et limites",
        state: "template" as const,
        values: { staff: { kind: "staff" as const } },
        blocks: [
          { type: "heading" as const, text: "Méthodologie" },
          {
            type: "paragraph" as const,
            text: "L'outil de suivi des mouvements de population de Flow monitoring sert à analyser les tendances de déplacement des individus observés. Le questionnaire a été ajusté afin d'intégrer l'approche « One Health ».",
          },
          { type: "paragraph" as const, text: "Les évaluations ont été menées par {staff} OIM." },
          { type: "heading" as const, text: "Limites" },
          {
            type: "paragraph" as const,
            text: "Les données présentées sont basées sur des estimations et des informations auto-déclarées. La collecte est effectuée de 08h00 à 17h00 ; les mouvements hors de ces périodes ne sont pas saisis.",
          },
        ],
      },
      {
        key: "acknowledgements",
        title: "Remerciements",
        state: "manual" as const,
        values: {},
        blocks: [
          { type: "heading" as const, text: "Remerciements" },
          { type: "paragraph" as const, text: "Section rédigée par la mission. Le modèle de document OIM fournit la mise en page ; le texte reste entièrement humain.", tone: "muted" as const },
          { type: "manual" as const },
        ],
      },
    ],
  };
}

/** Rounds of the demonstration project as read by GET /api/core/periods (settings.rounds). */
export function demoRounds(roundStart: string, roundEnd: string) {
  return [
    { id: "round-1", label: "Round 1 · 2 mars-2 juin 2026 · publié", from: roundStart, to: roundEnd, status: "published" as const },
    { id: "round-2", label: "Round 2 · Mahajanga, Boeny · juin", from: "2026-05-04", to: "2026-06-30", status: "ongoing" as const },
  ];
}
