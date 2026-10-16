/**
 * Texts written by the platform into generated files and e-mails, in the language of the report (`parameters.locale`).
 * The interface texts live in apps/web/messages; these are the few strings the worker writes itself. Business labels
 * (sections, captions, indicator names) come from the project configuration, never from here.
 */

export type ReportLocale = "fr" | "en";

/** Locale used by Intl for numbers and dates of each report language. */
export const INTL_LOCALE: Record<ReportLocale, string> = { fr: "fr-FR", en: "en-GB" };

export interface ReportMessages {
  draftPending: string;
  draftReviewed: string;
  notice: string;
  none: string;
  /** Paragraph of a section "to be written" that nobody wrote yet. */
  manualPending: string;
  /** Word used by the layout tokens whose unit is "pour cent". */
  perCent: string;
  /** Numbers written in words (layout tokens `format: words`), index = value. */
  numberWords: readonly string[];
  staff(enumerators: number, supervisors: number): string;
  /** "Entrées : 8 157" (French typography) or "Entries: 8,157". */
  labelValue(label: string, value: string): string;
  chartNoData: string;
  chartOther: string;
  /** Series name of a chart made of the totals of several indicators. */
  chartTotals: string;
  /** "38,2 % (sur 1 234)": a share followed by its denominator (R-RP-6, figures with their base). */
  shareOf(share: string, base: string): string;
  /** Watermark written on every slide of a presentation that includes provisional data. */
  draftStamp: string;
  chartCategory: string;
  chartDate: string;
  chartSheet(n: number): string;
  chartSheetNote(sheet: string): string;
  severity: Record<"warning" | "critical", string>;
  alertStatus: Record<"open" | "acknowledged" | "resolved", string>;
  periodRange(start: string, end: string): string;
  mail: {
    subject(title: string, period: string): string;
    greeting: string;
    intro(title: string, period: string, start: string, end: string): string;
    basis(validatedOnly: boolean, submissions: number | null): string;
    asOf(date: string): string;
    attachments(names: string): string;
    /** Introduction of the download links used instead of attachments that are too large. */
    links(expires: string): string;
    /** Intro sentence when the files are links rather than attachments. */
    introLinks(title: string, period: string, start: string, end: string): string;
    /** Warning of a distribution that explicitly allows provisional figures. */
    provisional: string;
    footer: string;
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

const FR: ReportMessages = {
  draftPending: "Brouillon IA - à relire",
  draftReviewed: "Brouillon IA - relu",
  notice: "Données provisoires : ce document inclut des données non encore validées.",
  none: "-",
  manualPending: "(Section à rédiger par la mission.)",
  perCent: "pour cent",
  numberWords: ["zéro", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize"],
  staff: (e, s) => `${plural(e, "enquêteur", "enquêteurs")} et ${plural(s, "superviseur", "superviseurs")}`,
  labelValue: (label, value) => `${label} : ${value}`,
  chartNoData: "(Aucune donnée pour ce graphique.)",
  chartOther: "Autres",
  chartTotals: "Total",
  shareOf: (share, base) => `${share} (sur ${base})`,
  draftStamp: "BROUILLON - données provisoires, non validées",
  chartCategory: "Catégorie",
  chartDate: "Date",
  chartSheet: (n) => `Graphique ${n}`,
  chartSheetNote: (sheet) => `Graphique : voir l'onglet « ${sheet} »`,
  severity: { warning: "Avertissement", critical: "Critique" },
  alertStatus: { open: "Ouverte", acknowledged: "Prise en compte", resolved: "Résolue" },
  periodRange: (start, end) => `du ${start} au ${end}`,
  mail: {
    subject: (title, period) => `${title} - ${period}`,
    greeting: "Bonjour,",
    intro: (title, period, start, end) => `Veuillez trouver ci-joint « ${title} » pour la période ${period} (du ${start} au ${end}).`,
    basis: (validatedOnly, n) =>
      `Base : ${validatedOnly ? "lots validés et publiés" : "tous les lots, y compris provisoires"}${n === null ? "" : ` (${plural(n, "soumission", "soumissions")})`}.`,
    asOf: (date) => `Données arrêtées au ${date}.`,
    attachments: (names) => `Pièces jointes : ${names}`,
    links: (expires) => `Les fichiers sont trop volumineux pour être joints. Liens de téléchargement (valables jusqu'au ${expires}) :`,
    introLinks: (title, period, start, end) => `« ${title} » est disponible pour la période ${period} (du ${start} au ${end}).`,
    provisional: "ATTENTION : ce rapport inclut des données provisoires, non encore validées. Ne pas diffuser au-delà des destinataires.",
    footer: "Ce message est envoyé automatiquement par la plateforme de données. Le document ne contient que des données agrégées. Merci de ne pas répondre à ce message.",
  },
};

const EN: ReportMessages = {
  draftPending: "AI draft - to be reviewed",
  draftReviewed: "AI draft - reviewed",
  notice: "Provisional data: this document includes data that is not yet validated.",
  none: "-",
  manualPending: "(Section to be written by the mission.)",
  perCent: "per cent",
  numberWords: ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen"],
  staff: (e, s) => `${plural(e, "enumerator", "enumerators")} and ${plural(s, "supervisor", "supervisors")}`,
  labelValue: (label, value) => `${label}: ${value}`,
  chartNoData: "(No data for this chart.)",
  chartOther: "Other",
  chartTotals: "Total",
  shareOf: (share, base) => `${share} (of ${base})`,
  draftStamp: "DRAFT - provisional data, not validated",
  chartCategory: "Category",
  chartDate: "Date",
  chartSheet: (n) => `Chart ${n}`,
  chartSheetNote: (sheet) => `Chart: see the "${sheet}" sheet`,
  severity: { warning: "Warning", critical: "Critical" },
  alertStatus: { open: "Open", acknowledged: "Acknowledged", resolved: "Resolved" },
  periodRange: (start, end) => `from ${start} to ${end}`,
  mail: {
    subject: (title, period) => `${title} - ${period}`,
    greeting: "Hello,",
    intro: (title, period, start, end) => `Please find attached "${title}" for the period ${period} (${start} to ${end}).`,
    basis: (validatedOnly, n) =>
      `Basis: ${validatedOnly ? "validated and published batches" : "all batches, provisional included"}${n === null ? "" : ` (${plural(n, "submission", "submissions")})`}.`,
    asOf: (date) => `Data as of ${date}.`,
    attachments: (names) => `Attachments: ${names}`,
    links: (expires) => `The files are too large to be attached. Download links (valid until ${expires}):`,
    introLinks: (title, period, start, end) => `"${title}" is available for the period ${period} (${start} to ${end}).`,
    provisional: "WARNING: this report includes provisional data that is not yet validated. Do not forward beyond the recipients.",
    footer: "This message is sent automatically by the data platform. The document only contains aggregated data. Please do not reply to this message.",
  },
};

const TABLE: Record<ReportLocale, ReportMessages> = { fr: FR, en: EN };

export function reportMessages(locale: ReportLocale | undefined | null): ReportMessages {
  return TABLE[locale === "en" ? "en" : "fr"];
}
